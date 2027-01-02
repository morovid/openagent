package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"time"
)

// The container's side of packages/engine/src/link-stream.ts, where the format is explained.
const (
	kindData byte = iota
	kindCredit
	kindEnd
	kindDone
	kindReset

	headerBytes  = 5
	windowBytes  = 1024 * 1024
	maxDataBytes = 64 * 1024
	// How long the engine may take to close a connection that has ended.
	closeTimeout = 10 * time.Second
)

var errBroken = errors.New("the connection to the engine broke")

// stream is one connection to the engine. It always reads, whether or not anyone takes the data.
type stream struct {
	conn   net.Conn
	reader *bufio.Reader

	writing sync.Mutex // Keeps the parts of a frame together.

	mutex    sync.Mutex
	changed  *sync.Cond
	received []byte
	credit   int  // How much the engine can still take.
	allowed  int  // How much the engine may still send.
	ended    bool // The engine has sent everything.
	finished bool // We have sent everything.
	closed   bool // By us, or because the connection broke.
	gone     chan struct{}
}

func newStream(conn net.Conn, reader *bufio.Reader) *stream {
	s := &stream{conn: conn, reader: reader, credit: windowBytes, allowed: windowBytes, gone: make(chan struct{})}
	s.changed = sync.NewCond(&s.mutex)
	go s.receive()
	return s
}

func (s *stream) send(kind byte, number int, data []byte) error {
	message := make([]byte, headerBytes, headerBytes+len(data))
	message[0] = kind
	binary.BigEndian.PutUint32(message[1:], uint32(number))
	s.writing.Lock()
	defer s.writing.Unlock()
	_, err := s.conn.Write(append(message, data...))
	return err
}

func (s *stream) receive() {
	defer close(s.gone)
	err := s.receiveFrames()
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if err != nil {
		s.closed = true
	}
	s.changed.Broadcast()
}

// receiveFrames returns when the engine closes the connection.
func (s *stream) receiveFrames() error {
	header := make([]byte, headerBytes)
	for {
		if _, err := io.ReadFull(s.reader, header); err != nil {
			return err
		}
		number := int(binary.BigEndian.Uint32(header[1:]))
		var data []byte
		if header[0] == kindData {
			s.mutex.Lock()
			allowed := s.allowed
			s.mutex.Unlock()
			if number > allowed {
				return errBroken
			}
			data = make([]byte, number)
			if _, err := io.ReadFull(s.reader, data); err != nil {
				return err
			}
		}
		s.mutex.Lock()
		switch header[0] {
		case kindData:
			s.allowed -= number
			s.received = append(s.received, data...)
		case kindCredit:
			s.credit += number
		case kindEnd:
			s.ended = true
		}
		s.changed.Broadcast()
		s.mutex.Unlock()
		if header[0] == kindEnd {
			if err := s.send(kindDone, 0, nil); err != nil {
				return err
			}
		}
	}
}

func (s *stream) Read(buffer []byte) (int, error) {
	s.mutex.Lock()
	for len(s.received) == 0 && !s.ended && !s.closed {
		s.changed.Wait()
	}
	if len(s.received) == 0 {
		defer s.mutex.Unlock()
		if s.ended {
			return 0, io.EOF
		}
		return 0, errBroken
	}
	count := copy(buffer, s.received)
	s.received = s.received[count:]
	s.allowed += count
	ended := s.ended
	s.mutex.Unlock()
	if !ended {
		// It may fail because the engine has just sent its last data and closed the connection.
		// Nothing is lost then. A connection that broke earlier shows in the next read.
		s.send(kindCredit, count, nil)
	}
	return count, nil
}

func (s *stream) Write(data []byte) (int, error) {
	written := 0
	for written < len(data) {
		s.mutex.Lock()
		for s.credit == 0 && !s.closed {
			s.changed.Wait()
		}
		if s.closed || s.finished {
			s.mutex.Unlock()
			return written, errBroken
		}
		count := min(len(data)-written, s.credit, maxDataBytes)
		s.credit -= count
		s.mutex.Unlock()
		if err := s.send(kindData, count, data[written:written+count]); err != nil {
			return written, err
		}
		written += count
	}
	return written, nil
}

func (s *stream) CloseWrite() error {
	s.mutex.Lock()
	s.finished = true
	s.mutex.Unlock()
	return s.send(kindEnd, 0, nil)
}

// Close lets the engine close the connection, because data may still be on its way there.
func (s *stream) Close() error {
	s.mutex.Lock()
	complete := s.finished && s.ended
	broken := s.closed
	s.closed = true
	s.changed.Broadcast()
	s.mutex.Unlock()
	if !complete && !broken {
		s.send(kindReset, 0, nil)
	}
	select {
	case <-s.gone:
	case <-time.After(closeTimeout):
	}
	return s.conn.Close()
}
