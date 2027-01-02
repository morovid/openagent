package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const engineSocket = "/run/openagent.sock"

// Connections the engine can use at once to reach a program in this container. Each one that gets
// used is replaced right away.
const idleConnections = 8

// request sends a request to the engine. It returns the connection once the engine agreed, with what
// was read of it together with the answer.
func request(head string, expected int) (net.Conn, *bufio.Reader, http.Header, error) {
	conn, err := net.Dial("unix", engineSocket)
	if err != nil {
		return nil, nil, nil, err
	}
	if _, err := io.WriteString(conn, head); err != nil {
		conn.Close()
		return nil, nil, nil, err
	}
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		conn.Close()
		return nil, nil, nil, err
	}
	if response.StatusCode != expected {
		conn.Close()
		return nil, nil, nil, errors.New(response.Status)
	}
	return conn, reader, response.Header, nil
}

// reach asks the engine for a connection to a site or to another container.
func reach(host string, port uint16) (*stream, error) {
	target := net.JoinHostPort(host, fmt.Sprint(port))
	head := fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
	conn, reader, _, err := request(head, http.StatusOK)
	if err != nil {
		return nil, err
	}
	return newStream(conn, reader), nil
}

// reportDatagram tells the engine about traffic that it has no way to pass on.
func reportDatagram(host string, port uint16) {
	target := net.JoinHostPort(host, fmt.Sprint(port))
	head := fmt.Sprintf("POST /datagram HTTP/1.1\r\nHost: %s\r\nContent-Length: 0\r\n\r\n", target)
	if conn, _, _, err := request(head, http.StatusNoContent); err == nil {
		conn.Close()
	}
}

func acceptForever() error {
	for range idleConnections - 1 {
		go acceptLoop()
	}
	acceptLoop()
	return nil
}

// acceptLoop keeps one connection open that waits for the engine to reach a program in here.
func acceptLoop() {
	const head = "GET /accept HTTP/1.1\r\nHost: engine\r\nConnection: Upgrade\r\nUpgrade: openagent-link\r\n\r\n"
	for {
		conn, reader, header, err := request(head, http.StatusSwitchingProtocols)
		if err != nil {
			// The engine may be restarting its side.
			time.Sleep(200 * time.Millisecond)
			continue
		}
		go serve(conn, reader, header.Get("Openagent-Port"))
	}
}

// serve first sends one byte, so that the engine knows that a program listens.
func serve(conn net.Conn, reader *bufio.Reader, port string) {
	program, err := dialOwn(port)
	if err != nil {
		conn.Close()
		return
	}
	if _, err := conn.Write([]byte{1}); err != nil {
		conn.Close()
		program.Close()
		return
	}
	relay(newStream(conn, reader), program)
}

func dialOwn(port string) (*net.TCPConn, error) {
	var conn net.Conn
	var err error
	for _, host := range []string{"127.0.0.1", "::1"} {
		if conn, err = net.DialTimeout("tcp", net.JoinHostPort(host, port), 5*time.Second); err == nil {
			return conn.(*net.TCPConn), nil
		}
	}
	return nil, fmt.Errorf("nothing listens on port %s", strings.TrimSpace(port))
}

type halfCloser interface {
	io.ReadWriteCloser
	CloseWrite() error
}

// relay copies both ways. One side may finish sending and still get an answer.
func relay(left, right halfCloser) {
	done := make(chan error, 2)
	pass := func(to, from halfCloser) {
		_, err := io.Copy(to, from)
		if err == nil {
			err = to.CloseWrite()
		}
		done <- err
	}
	go pass(left, right)
	go pass(right, left)
	if <-done == nil {
		<-done
	}
	left.Close()
	right.Close()
}
