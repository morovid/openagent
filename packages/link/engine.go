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

// stream is a connection whose first bytes may already have been read with the HTTP header.
type stream struct {
	net.Conn
	reader *bufio.Reader
}

func (s *stream) Read(buffer []byte) (int, error) { return s.reader.Read(buffer) }

func (s *stream) CloseWrite() error { return s.Conn.(*net.UnixConn).CloseWrite() }

// request sends a request to the engine and returns the connection once it became a plain stream.
func request(head string, expected int) (*stream, http.Header, error) {
	conn, err := net.Dial("unix", engineSocket)
	if err != nil {
		return nil, nil, err
	}
	if _, err := io.WriteString(conn, head); err != nil {
		conn.Close()
		return nil, nil, err
	}
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		conn.Close()
		return nil, nil, err
	}
	if response.StatusCode != expected {
		conn.Close()
		return nil, nil, errors.New(response.Status)
	}
	return &stream{conn, reader}, response.Header, nil
}

// reach asks the engine for a connection to a site or to another container.
func reach(host string, port uint16) (*stream, error) {
	target := net.JoinHostPort(host, fmt.Sprint(port))
	head := fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
	conn, _, err := request(head, http.StatusOK)
	return conn, err
}

// reportDatagram tells the engine about traffic that it has no way to pass on.
func reportDatagram(host string, port uint16) {
	target := net.JoinHostPort(host, fmt.Sprint(port))
	head := fmt.Sprintf("POST /datagram HTTP/1.1\r\nHost: %s\r\nContent-Length: 0\r\n\r\n", target)
	if conn, _, err := request(head, http.StatusNoContent); err == nil {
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
		conn, header, err := request(head, http.StatusSwitchingProtocols)
		if err != nil {
			// The engine may be restarting its side.
			time.Sleep(200 * time.Millisecond)
			continue
		}
		go serve(conn, header.Get("Openagent-Port"))
	}
}

// serve first sends one byte, so that the engine knows that a program listens.
func serve(conn *stream, port string) {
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
	relay(conn, program)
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
	net.Conn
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
