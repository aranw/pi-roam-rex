// Command rex-relay listens on TCP 127.0.0.1:<port> and splices every
// incoming connection to a freshly started `pi-env serve --token <token>`
// child process. It is meant to be run on a remote Rex host, inside a
// detached terminal block, so that a byte stream from the Mac reaches a
// pi-env daemon on that host.
//
// Protocol: the first bytes on each connection are a single line
// "<token>\n" (a trailing "\r" is stripped), read one byte at a time so
// nothing past the newline is consumed. The line "PING" is a health check
// answered with "PONG\n" without starting a child. Any other line must be
// a non-empty, at most 128 character hexadecimal token; after it the
// connection is spliced verbatim to the child's stdin/stdout.
package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	// maxPreambleBytes is the most non-newline bytes accepted on the first line.
	maxPreambleBytes = 256
	// maxTokenLen is the longest accepted token, in characters.
	maxTokenLen = 128
	// preambleTimeout bounds how long a fresh connection may stay silent
	// before sending its first line.
	preambleTimeout = 30 * time.Second
	// stdoutDrainTimeout bounds how long we wait for the child's stdout to
	// reach the client after the child has been reaped. A well-behaved child
	// closes stdout on exit, so this only matters if something else inherited
	// the pipe.
	stdoutDrainTimeout = 2 * time.Second
)

const usageText = `Usage: rex-relay --port <port> [--daemon <path>]

Listens on TCP 127.0.0.1:<port> only. For every accepted connection:

  - the first line is read one byte at a time, up to 256 bytes, ending at "\n"
    (a trailing "\r" is stripped);
  - the line "PING" is answered with "PONG\n" and the connection is closed;
  - any other line is the token: non-empty, at most 128 characters, only
    hexadecimal digits (0-9, a-f, A-F);
  - the relay starts

        <daemon> serve --token <token>

    with no shell involved, copies the connection to the child's stdin (and
    closes it on EOF, which makes pi-env serve exit) and copies the child's
    stdout back to the connection. When the child's stdout ends the relay
    half-closes the connection for writing, reaps the child and closes the
    connection. If the child exits on its own the connection is closed too.

Flags:
  --port <port>     TCP port to listen on, 1..65535 (required)
  --daemon <path>   path to the pi-env daemon (default: "pi-env" next to the
                    rex-relay executable, or "pi-env" from PATH if that file
                    does not exist)
  -h, --help        show this help

The relay prints "rex-relay: listening on 127.0.0.1:<port>" to stderr once it
is listening, and exits 0 on SIGINT or SIGTERM.
`

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	fs := flag.NewFlagSet("rex-relay", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.Usage = func() { fmt.Fprint(fs.Output(), usageText) }

	port := fs.Int("port", 0, "TCP port to listen on (127.0.0.1 only)")
	daemon := fs.String("daemon", "", "path to the pi-env daemon")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "rex-relay: unexpected argument %q\n", fs.Arg(0))
		fs.Usage()
		return 2
	}
	if *port < 1 || *port > 65535 {
		if !flagWasSet(fs, "port") {
			fmt.Fprintln(os.Stderr, "rex-relay: --port is required")
		} else {
			fmt.Fprintf(os.Stderr, "rex-relay: invalid port %d (must be 1..65535)\n", *port)
		}
		fs.Usage()
		return 2
	}

	daemonPath := resolveDaemon(*daemon)

	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(*port))
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "rex-relay: listen %s: %v\n", addr, err)
		return 1
	}

	// Install the signal handler before announcing that we are listening:
	// a supervisor may send SIGTERM the moment it sees that line.
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	var stopping atomic.Bool
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-sigCh:
			stopping.Store(true)
			ln.Close()
		case <-done:
		}
	}()

	fmt.Fprintf(os.Stderr, "rex-relay: listening on %s\n", addr)

	for {
		conn, err := ln.Accept()
		if err != nil {
			if stopping.Load() {
				return 0
			}
			if errors.Is(err, net.ErrClosed) {
				fmt.Fprintf(os.Stderr, "rex-relay: accept: %v\n", err)
				return 1
			}
			fmt.Fprintf(os.Stderr, "rex-relay: accept: %v\n", err)
			// Avoid a hot spin if the listener is in a persistently bad
			// state; a transient failure must never stop the accept loop.
			time.Sleep(50 * time.Millisecond)
			continue
		}
		go handleConn(conn, daemonPath, os.Stderr)
	}
}

func flagWasSet(fs *flag.FlagSet, name string) bool {
	found := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			found = true
		}
	})
	return found
}

// resolveDaemon returns the daemon path to use: the explicit --daemon value
// if given, otherwise "pi-env" next to the rex-relay executable if that file
// exists, otherwise "pi-env" (looked up on PATH by exec).
func resolveDaemon(explicit string) string {
	if explicit != "" {
		return explicit
	}
	if exe, err := os.Executable(); err == nil {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		cand := filepath.Join(filepath.Dir(exe), "pi-env")
		if fi, err := os.Stat(cand); err == nil && fi.Mode().IsRegular() {
			return cand
		}
	}
	return "pi-env"
}

// validToken reports whether s is a non-empty, at most 128 character string
// of hexadecimal digits only.
func validToken(s string) bool {
	if len(s) == 0 || len(s) > maxTokenLen {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			continue
		}
		return false
	}
	return true
}

var errPreambleTooLong = errors.New("line exceeds 256 bytes")

// readPreamble reads one line from r one byte at a time, so it never
// consumes any byte past the terminating '\n'. The newline itself and one
// optional trailing '\r' are stripped. At most maxPreambleBytes non-newline
// bytes are accepted.
func readPreamble(r io.Reader) (string, error) {
	buf := make([]byte, 0, 64)
	var one [1]byte
	for {
		n, err := r.Read(one[:])
		if n == 1 {
			b := one[0]
			if b == '\n' {
				if len(buf) > 0 && buf[len(buf)-1] == '\r' {
					buf = buf[:len(buf)-1]
				}
				return string(buf), nil
			}
			if len(buf) >= maxPreambleBytes {
				return "", errPreambleTooLong
			}
			buf = append(buf, b)
			continue
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return "", io.ErrUnexpectedEOF
			}
			return "", err
		}
	}
}

// handleConn serves one accepted TCP connection. It always closes conn before
// returning. It never panics the accept loop: a failed connection is only
// logged.
func handleConn(conn net.Conn, daemon string, logw io.Writer) {
	defer conn.Close()

	_ = conn.SetReadDeadline(time.Now().Add(preambleTimeout))
	line, err := readPreamble(conn)
	if err != nil {
		fmt.Fprintf(logw, "rex-relay: %s: bad preamble: %v\n", conn.RemoteAddr(), err)
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	if line == "PING" {
		_, _ = conn.Write([]byte("PONG\n"))
		return
	}

	token := line
	if !validToken(token) {
		fmt.Fprintf(logw, "rex-relay: %s: invalid token\n", conn.RemoteAddr())
		return
	}

	if err := splice(conn, daemon, token, logw); err != nil {
		fmt.Fprintf(logw, "rex-relay: %s: %v\n", conn.RemoteAddr(), err)
	}
}

// splice starts `<daemon> serve --token <token>` and copies bytes both ways
// between conn and the child until both sides are done, then closes conn.
func splice(conn net.Conn, daemon, token string, logw io.Writer) error {
	cmd := exec.Command(daemon, "serve", "--token", token)

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return fmt.Errorf("stdin pipe: %w", err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		stdin.Close()
		return fmt.Errorf("stdout pipe: %w", err)
	}
	cmd.Stdout = outW
	pw := &prefixWriter{dst: logw, prefix: "[pi-env] "}
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		stdin.Close()
		outR.Close()
		outW.Close()
		return fmt.Errorf("start %s: %w", daemon, err)
	}
	// The child holds the write end of stdout now; close our copy so that
	// reading outR yields EOF as soon as the child (and anything that
	// inherited it) is gone.
	outW.Close()

	// Connection -> child stdin. On EOF or error, close stdin: pi-env serve
	// exits on stdin EOF.
	go func() {
		_, _ = io.Copy(stdin, conn)
		stdin.Close()
	}()

	// Child stdout -> connection. When stdout ends, half-close the
	// connection for writing so the peer sees EOF on its read side.
	copyDone := make(chan struct{})
	go func() {
		defer close(copyDone)
		_, _ = io.Copy(conn, outR)
		if tcp, ok := conn.(*net.TCPConn); ok {
			_ = tcp.CloseWrite()
		} else if cw, ok := conn.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
	}()

	waitErr := cmd.Wait()
	pw.Close()

	// The child is reaped. Normally its stdout has reached EOF by now and
	// the copier has finished; give it that chance, but do not wait forever
	// if something else still holds the pipe open.
	select {
	case <-copyDone:
	case <-time.After(stdoutDrainTimeout):
		// Full close unblocks the copier's write; it then exits.
		conn.Close()
		<-copyDone
	}
	outR.Close()
	// Make sure the connection is closed: if the child exited on its own
	// this is what lets a still-connected peer notice.
	conn.Close()

	if waitErr != nil {
		return fmt.Errorf("daemon exited: %v", waitErr)
	}
	return nil
}

// prefixWriter is an io.Writer that forwards complete lines to dst, each
// prefixed with prefix. A trailing partial line is flushed by Close.
type prefixWriter struct {
	dst    io.Writer
	prefix string

	mu  sync.Mutex
	buf []byte
}

func (w *prefixWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		line := make([]byte, 0, len(w.prefix)+i+1)
		line = append(line, w.prefix...)
		line = append(line, w.buf[:i+1]...)
		_, _ = w.dst.Write(line)
		w.buf = w.buf[i+1:]
	}
	return len(p), nil
}

// Close flushes any unterminated trailing line. It does not close dst.
func (w *prefixWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.buf) > 0 {
		line := make([]byte, 0, len(w.prefix)+len(w.buf)+1)
		line = append(line, w.prefix...)
		line = append(line, w.buf...)
		if line[len(line)-1] != '\n' {
			line = append(line, '\n')
		}
		_, _ = w.dst.Write(line)
		w.buf = nil
	}
	return nil
}
