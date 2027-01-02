// Link connects a container without a network to the engine. It runs inside the container and has
// one way out: a unix socket of the engine. A tunnel device catches whatever programs send, so
// they need no proxy settings. What may be reached is decided by the engine, not here.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const usage = `Usage:
  link up <own name>       connect this container and keep it connected
  link wait <command...>   run the command once the container is connected
  link end <id>            end a command and everything it started
  link connected           succeed if this container is connected`

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "link:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	switch {
	case len(args) == 2 && args[0] == "up":
		return up(args[1])
	case len(args) >= 2 && args[0] == "wait":
		return wait(args[1:])
	case len(args) == 2 && args[0] == "end":
		return end("OPENAGENT_COMMAND_ID=" + args[1])
	case len(args) == 1 && args[0] == "connected":
		if !isUp() {
			return errors.New("not connected")
		}
		return nil
	}
	return fmt.Errorf("wrong use\n%s", usage)
}

func up(ownName string) error {
	names := newNames(ownName)
	if err := startTunnel(names); err != nil {
		return err
	}
	return acceptForever()
}

// wait becomes the command, so that it gets signals as if it had been started directly.
func wait(command []string) error {
	for !isUp() {
		time.Sleep(10 * time.Millisecond)
	}
	path, err := exec.LookPath(command[0])
	if err != nil {
		return err
	}
	if !filepath.IsAbs(path) {
		if path, err = filepath.Abs(path); err != nil {
			return err
		}
	}
	return syscall.Exec(path, command, os.Environ())
}

// end kills all processes with this variable. It looks again until it finds none, because they
// may start others in the meantime.
func end(variable string) error {
	for found := true; found; {
		found = false
		processes, err := filepath.Glob("/proc/[0-9]*")
		if err != nil {
			return err
		}
		for _, process := range processes {
			environment, err := os.ReadFile(filepath.Join(process, "environ"))
			if err != nil || !slices.Contains(strings.Split(string(environment), "\x00"), variable) {
				continue
			}
			pid, err := strconv.Atoi(filepath.Base(process))
			if err == nil && syscall.Kill(pid, syscall.SIGKILL) == nil {
				found = true
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	return nil
}
