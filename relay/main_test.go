package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// fakeDaemonScript is a tiny stand-in for `pi-env serve`. It checks its
// arguments, optionally records its pid, greets with the token, echoes stdin
// lines back, and exits when stdin reaches EOF.
const fakeDaemonScript = `#!/bin/sh
# Fake pi-env daemon: <daemon> serve --token <hex>
if [ "$1" != "serve" ] || [ "$2" != "--token" ] || [ -z "$3" ]; then
  echo "fake-daemon: bad arguments: $*" >&2
  exit 64
fi
case "$3" in
  *[!0-9a-fA-F]*)
    echo "fake-daemon: token is not hexadecimal: $3" >&2
    exit 65
    ;;
esac
if [ -n "$FAKE_DAEMON_PIDFILE" ]; then
  echo "$$" >> "$FAKE_DAEMON_PIDFILE"
fi
if [ "$3" = "5eed" ]; then
  echo "fake-daemon-stderr" >&2
fi
printf 'HELLO %s\n' "$3"
if [ "$3" = "deadbeef" ]; then
  printf 'BYE\n'
  exit 0
fi
while IFS= read -r line || [ -n "$line" ]; do
  printf 'ECHO %s\r\n' "$line"
done
exit 0
`

var (
	testRelayBin   string
	testFakeDaemon string
	testSharedDir  string
)

func TestMain(m *testing.M) {
	code, err := runTestMain(m)
	if err != nil {
		fmt.Fprintln(os.Stderr, "test setup:", err)
		os.Exit(1)
	}
	os.Exit(code)
}

func runTestMain(m *testing.M) (int, error) {
	dir, err := os.MkdirTemp("", "rex-relay-test-")
	if err != nil {
		return 1, err
	}
	defer os.RemoveAll(dir)
	testSharedDir = dir

	pkgDir, err := os.Getwd()
	if err != nil {
		return 1, err
	}

	testRelayBin = filepath.Join(dir, "rex-relay")
	build := exec.Command(goTool(), "build", "-o", testRelayBin, ".")
	build.Dir = pkgDir
	if out, err := build.CombinedOutput(); err != nil {
		return 1, fmt.Errorf("go build: %v\n%s", err, out)
	}

	testFakeDaemon = filepath.Join(dir, "fake-daemon.sh")
	if err := os.WriteFile(testFakeDaemon, []byte(fakeDaemonScript), 0o755); err != nil {
		return 1, err
	}

	return m.Run(), nil
}

// goTool returns the go command belonging to the toolchain running the tests.
// `go` is not necessarily on PATH (it lives in /usr/local/go/bin here).
func goTool() string {
	if root := runtime.GOROOT(); root != "" {
		cand := filepath.Join(root, "bin", "go")
		if fi, err := os.Stat(cand); err == nil && !fi.IsDir() {
			return cand
		}
	}
	return "go"
}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve free port: %v", err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

type relayProc struct {
	t      *testing.T
	cmd    *exec.Cmd
	port   int
	waitCh chan error

	mu      sync.Mutex
	log     []string
	stopped bool
	exitErr error
}

// startRelay launches bin on a free port and waits until it logs that it is
// listening. An empty daemon means the --daemon flag is omitted.
func startRelay(t *testing.T, bin, daemon string, extraEnv ...string) *relayProc {
	t.Helper()
	port := freePort(t)
	args := []string{"--port", strconv.Itoa(port)}
	if daemon != "" {
		args = append(args, "--daemon", daemon)
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = append(os.Environ(), extraEnv...)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatalf("stderr pipe: %v", err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatalf("start relay: %v", err)
	}

	p := &relayProc{t: t, cmd: cmd, port: port, waitCh: make(chan error, 1)}
	want := fmt.Sprintf("rex-relay: listening on 127.0.0.1:%d", port)
	ready := make(chan struct{})
	go func() {
		sc := bufio.NewScanner(stderr)
		signalled := false
		for sc.Scan() {
			line := sc.Text()
			p.mu.Lock()
			p.log = append(p.log, line)
			p.mu.Unlock()
			if !signalled && line == want {
				signalled = true
				close(ready)
			}
		}
		p.waitCh <- cmd.Wait()
	}()

	select {
	case <-ready:
	case err := <-p.waitCh:
		t.Fatalf("relay exited before it was listening: %v\nlog:\n%s", err, p.logString())
	case <-time.After(5 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatalf("timed out waiting for relay to listen\nlog:\n%s", p.logString())
	}
	t.Cleanup(func() { p.stop() })
	return p
}

func (p *relayProc) addr() string {
	return "127.0.0.1:" + strconv.Itoa(p.port)
}

func (p *relayProc) logString() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return strings.Join(p.log, "\n")
}

func (p *relayProc) waitForLog(substr string, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if strings.Contains(p.logString(), substr) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// signal sends sig to the relay process.
func (p *relayProc) signal(sig os.Signal) {
	p.t.Helper()
	if err := p.cmd.Process.Signal(sig); err != nil && !errors.Is(err, os.ErrProcessDone) {
		p.t.Fatalf("signal relay: %v", err)
	}
}

// waitExit waits for the relay process to exit and returns the result of
// cmd.Wait (nil means exit status 0). It reports false on timeout.
func (p *relayProc) waitExit(timeout time.Duration) (error, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stopped {
		return p.exitErr, true
	}
	select {
	case p.exitErr = <-p.waitCh:
		p.stopped = true
		return p.exitErr, true
	case <-time.After(timeout):
		return nil, false
	}
}

// stop terminates the relay (SIGTERM) and returns the result of cmd.Wait:
// nil means the relay exited with status 0.
func (p *relayProc) stop() error {
	if err, ok := p.waitExit(0); ok {
		return err
	}
	_ = p.cmd.Process.Signal(syscall.SIGTERM)
	err, ok := p.waitExit(5 * time.Second)
	if !ok {
		_ = p.cmd.Process.Kill()
		err, _ = p.waitExit(5 * time.Second)
	}
	return err
}

func dialRelay(t *testing.T, p *relayProc) net.Conn {
	t.Helper()
	conn, err := net.DialTimeout("tcp4", p.addr(), 3*time.Second)
	if err != nil {
		t.Fatalf("dial relay: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

// readAllWithTimeout reads until the peer closes; it fails the test if the
// peer keeps the connection open past the timeout. A connection reset is
// accepted as "closed": when the relay rejects a line and closes a socket
// that still has unread bytes queued, the kernel sends RST instead of FIN.
func readAllWithTimeout(t *testing.T, conn net.Conn, timeout time.Duration) string {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	data, err := io.ReadAll(conn)
	if err != nil && !errors.Is(err, syscall.ECONNRESET) {
		t.Fatalf("expected EOF from relay, got error after %q: %v", data, err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	return string(data)
}

func readLineWithTimeout(t *testing.T, r *bufio.Reader, timeout time.Duration) string {
	t.Helper()
	type result struct {
		line string
		err  error
	}
	ch := make(chan result, 1)
	go func() {
		line, err := r.ReadString('\n')
		ch <- result{line, err}
	}()
	select {
	case res := <-ch:
		if res.err != nil {
			t.Fatalf("read line: %v (partial %q)", res.err, res.line)
		}
		return res.line
	case <-time.After(timeout):
		t.Fatalf("timed out reading a line from relay")
		return ""
	}
}

func pidAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func readPids(t *testing.T, path string) []int {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("read pidfile: %v", err)
	}
	var pids []int
	for _, f := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(f)
		if err != nil {
			t.Fatalf("bad pid %q in %s", f, path)
		}
		pids = append(pids, pid)
	}
	return pids
}

func waitForPids(t *testing.T, path string, n int, timeout time.Duration) []int {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		pids := readPids(t, path)
		if len(pids) >= n {
			return pids
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %d pid(s) in %s (saw %v)", n, path, pids)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// ---------------------------------------------------------------------------

func TestPing(t *testing.T) {
	pidfile := filepath.Join(t.TempDir(), "pids")
	p := startRelay(t, testRelayBin, testFakeDaemon, "FAKE_DAEMON_PIDFILE="+pidfile)

	for _, line := range []string{"PING\n", "PING\r\n"} {
		conn := dialRelay(t, p)
		if _, err := conn.Write([]byte(line)); err != nil {
			t.Fatalf("write %q: %v", line, err)
		}
		if got := readAllWithTimeout(t, conn, 3*time.Second); got != "PONG\n" {
			t.Fatalf("PING %q: got %q, want %q", line, got, "PONG\n")
		}
		conn.Close()
	}

	// PING must not start a child.
	time.Sleep(100 * time.Millisecond)
	if pids := readPids(t, pidfile); len(pids) != 0 {
		t.Fatalf("PING started daemon process(es): %v", pids)
	}
	// The relay is still healthy afterwards.
	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("PING\n")); err != nil {
		t.Fatal(err)
	}
	if got := readAllWithTimeout(t, conn, 3*time.Second); got != "PONG\n" {
		t.Fatalf("second PING: got %q", got)
	}
}

func TestInvalidTokenRejected(t *testing.T) {
	pidfile := filepath.Join(t.TempDir(), "pids")
	p := startRelay(t, testRelayBin, testFakeDaemon, "FAKE_DAEMON_PIDFILE="+pidfile)

	cases := map[string]string{
		"not-hex":       "zzzz\n",
		"non-ascii":     "héllo\n",
		"empty":         "\n",
		"only-cr":       "\r\n",
		"space":         " deadbeef\n",
		"separator":     "dead beef\n",
		"too-long":      strings.Repeat("a", maxTokenLen+1) + "\n",
		"too-long-crlf": strings.Repeat("A", maxTokenLen+1) + "\r\n",
		"over-256":      strings.Repeat("b", maxPreambleBytes+10) + "\n",
		"no-newline":    strings.Repeat("c", maxPreambleBytes+1),
	}
	for name, line := range cases {
		t.Run(name, func(t *testing.T) {
			conn := dialRelay(t, p)
			if _, err := conn.Write([]byte(line)); err != nil {
				// The relay may already have closed the connection because
				// it rejected the oversized preamble; that is fine.
				t.Logf("write: %v", err)
			}
			if name == "no-newline" {
				// Wait for the relay to reject the overlong preamble, then
				// verify the connection is closed.
				_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
				if n, err := conn.Read(make([]byte, 16)); n != 0 || err == nil {
					t.Fatalf("expected closed connection, got n=%d err=%v", n, err)
				}
				return
			}
			if got := readAllWithTimeout(t, conn, 3*time.Second); got != "" {
				t.Fatalf("invalid token %q produced output %q", line, got)
			}
			conn.Close()
		})
	}

	time.Sleep(100 * time.Millisecond)
	if pids := readPids(t, pidfile); len(pids) != 0 {
		t.Fatalf("invalid tokens started daemon process(es): %v", pids)
	}

	// None of the bad connections disturbed the accept loop.
	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("PING\n")); err != nil {
		t.Fatal(err)
	}
	if got := readAllWithTimeout(t, conn, 3*time.Second); got != "PONG\n" {
		t.Fatalf("PING after bad connections: got %q", got)
	}
}

func TestValidTokenSplices(t *testing.T) {
	pidfile := filepath.Join(t.TempDir(), "pids")
	p := startRelay(t, testRelayBin, testFakeDaemon, "FAKE_DAEMON_PIDFILE="+pidfile)

	conn := dialRelay(t, p)
	// Mixed case hex must be accepted and passed through unchanged.
	const token = "0a1B2c3D"
	if _, err := conn.Write([]byte(token + "\n")); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(conn)
	if got := readLineWithTimeout(t, r, 5*time.Second); got != "HELLO "+token+"\n" {
		t.Fatalf("greeting: got %q, want %q", got, "HELLO "+token+"\n")
	}

	// Bytes written to the socket reach the daemon and come back.
	for _, msg := range []string{"hello world", "second line", "token=not-a-secret"} {
		if _, err := conn.Write([]byte(msg + "\n")); err != nil {
			t.Fatalf("write %q: %v", msg, err)
		}
		if got := readLineWithTimeout(t, r, 5*time.Second); got != "ECHO "+msg+"\r\n" {
			t.Fatalf("echo of %q: got %q", msg, got)
		}
	}
	// A second connection right after still works.
	conn2 := dialRelay(t, p)
	if _, err := conn2.Write([]byte("ff\n")); err != nil {
		t.Fatal(err)
	}
	if got := readLineWithTimeout(t, bufio.NewReader(conn2), 5*time.Second); got != "HELLO ff\n" {
		t.Fatalf("second connection greeting: got %q", got)
	}
	conn2.Close()

	// Closing the write side sends EOF to the daemon; it exits, its stdout
	// ends, and the relay closes our read side.
	if err := conn.(*net.TCPConn).CloseWrite(); err != nil {
		t.Fatal(err)
	}
	if rest := readAllWithTimeout(t, conn, 5*time.Second); rest != "" {
		t.Fatalf("unexpected trailing data after half-close: %q", rest)
	}
	pids := waitForPids(t, pidfile, 2, 5*time.Second)
	deadline := time.Now().Add(5 * time.Second)
	for pidAlive(pids[0]) {
		if time.Now().After(deadline) {
			t.Fatalf("daemon pid %d still alive after client half-closed", pids[0])
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestSimultaneousConnections(t *testing.T) {
	pidfile := filepath.Join(t.TempDir(), "pids")
	p := startRelay(t, testRelayBin, testFakeDaemon, "FAKE_DAEMON_PIDFILE="+pidfile)

	tokens := []string{"aa11", "BB22cc", "00"}
	type client struct {
		token string
		conn  net.Conn
		r     *bufio.Reader
	}
	var clients []*client
	for _, tok := range tokens {
		conn := dialRelay(t, p)
		if _, err := conn.Write([]byte(tok + "\r\n")); err != nil {
			t.Fatal(err)
		}
		clients = append(clients, &client{token: tok, conn: conn, r: bufio.NewReader(conn)})
	}
	// Every connection gets its own child, all alive at the same time.
	for _, c := range clients {
		if got := readLineWithTimeout(t, c.r, 5*time.Second); got != "HELLO "+c.token+"\n" {
			t.Fatalf("token %s: greeting %q", c.token, got)
		}
	}
	pids := waitForPids(t, pidfile, len(tokens), 5*time.Second)
	seen := map[int]bool{}
	for _, pid := range pids {
		seen[pid] = true
		if !pidAlive(pid) {
			t.Fatalf("daemon pid %d for one of %v died early", pid, tokens)
		}
	}
	if len(seen) != len(tokens) {
		t.Fatalf("expected %d distinct daemon pids, got %v", len(tokens), pids)
	}

	// Interleave the traffic and make sure nothing is cross-wired.
	for round := 0; round < 3; round++ {
		for i, c := range clients {
			msg := fmt.Sprintf("round-%d-client-%d", round, i)
			if _, err := c.conn.Write([]byte(msg + "\n")); err != nil {
				t.Fatalf("write on client %d: %v", i, err)
			}
			if got := readLineWithTimeout(t, c.r, 5*time.Second); got != "ECHO "+msg+"\r\n" {
				t.Fatalf("client %d (token %s): got %q for %q", i, c.token, got, msg)
			}
		}
	}
	for _, c := range clients {
		c.conn.Close()
	}
	deadline := time.Now().Add(5 * time.Second)
	for _, pid := range pids {
		for pidAlive(pid) {
			if time.Now().After(deadline) {
				t.Fatalf("daemon pid %d still alive after all clients closed", pid)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
}

func TestClosingConnectionEndsChild(t *testing.T) {
	pidfile := filepath.Join(t.TempDir(), "pids")
	p := startRelay(t, testRelayBin, testFakeDaemon, "FAKE_DAEMON_PIDFILE="+pidfile)

	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("c0ffee\n")); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(conn)
	if got := readLineWithTimeout(t, r, 5*time.Second); got != "HELLO c0ffee\n" {
		t.Fatalf("greeting: got %q", got)
	}
	pids := waitForPids(t, pidfile, 1, 5*time.Second)
	pid := pids[0]
	if !pidAlive(pid) {
		t.Fatalf("daemon pid %d is not running", pid)
	}

	// Closing the client connection closes the child's stdin; the fake
	// daemon exits at EOF and the relay reaps it.
	conn.Close()
	deadline := time.Now().Add(5 * time.Second)
	for pidAlive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("daemon pid %d still alive 5s after client closed the connection", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}

	// The relay itself is unaffected.
	conn2 := dialRelay(t, p)
	if _, err := conn2.Write([]byte("PING\n")); err != nil {
		t.Fatal(err)
	}
	if got := readAllWithTimeout(t, conn2, 3*time.Second); got != "PONG\n" {
		t.Fatalf("PING after child ended: got %q", got)
	}
}

func TestChildExitClosesConnection(t *testing.T) {
	p := startRelay(t, testRelayBin, testFakeDaemon)

	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("deadbeef\n")); err != nil {
		t.Fatal(err)
	}
	// The fake daemon prints BYE and exits on its own while the client is
	// still connected and has not closed its write side.
	if got := readAllWithTimeout(t, conn, 5*time.Second); got != "HELLO deadbeef\nBYE\n" {
		t.Fatalf("got %q, want greeting and BYE then EOF", got)
	}
}

func TestDaemonStartFailureDoesNotStopRelay(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "no-such-pi-env")
	p := startRelay(t, testRelayBin, missing)

	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("abcd\n")); err != nil {
		t.Fatal(err)
	}
	if got := readAllWithTimeout(t, conn, 5*time.Second); got != "" {
		t.Fatalf("failed daemon start produced output %q", got)
	}
	if !p.waitForLog("start", 2*time.Second) {
		t.Fatalf("relay did not log the failed start; log:\n%s", p.logString())
	}

	conn2 := dialRelay(t, p)
	if _, err := conn2.Write([]byte("PING\n")); err != nil {
		t.Fatal(err)
	}
	if got := readAllWithTimeout(t, conn2, 3*time.Second); got != "PONG\n" {
		t.Fatalf("PING after failed start: got %q", got)
	}
}

func TestDaemonStderrIsPrefixed(t *testing.T) {
	p := startRelay(t, testRelayBin, testFakeDaemon)

	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("5eed\n")); err != nil {
		t.Fatal(err)
	}
	if got := readLineWithTimeout(t, bufio.NewReader(conn), 5*time.Second); got != "HELLO 5eed\n" {
		t.Fatalf("greeting: got %q", got)
	}
	if !p.waitForLog("[pi-env] fake-daemon-stderr", 3*time.Second) {
		t.Fatalf("daemon stderr not prefixed on relay stderr; log:\n%s", p.logString())
	}
	conn.Close()
}

func TestDefaultDaemonNextToExecutable(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "rex-relay")

	src, err := os.ReadFile(testRelayBin)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bin, src, 0o755); err != nil {
		t.Fatal(err)
	}
	// "pi-env" sitting next to rex-relay, no --daemon flag.
	if err := os.WriteFile(filepath.Join(dir, "pi-env"), []byte(fakeDaemonScript), 0o755); err != nil {
		t.Fatal(err)
	}

	p := startRelay(t, bin, "")
	conn := dialRelay(t, p)
	if _, err := conn.Write([]byte("abc123\n")); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(conn)
	if got := readLineWithTimeout(t, r, 5*time.Second); got != "HELLO abc123\n" {
		t.Fatalf("greeting from default daemon: got %q", got)
	}
	if _, err := conn.Write([]byte("hi\n")); err != nil {
		t.Fatal(err)
	}
	if got := readLineWithTimeout(t, r, 5*time.Second); got != "ECHO hi\r\n" {
		t.Fatalf("echo from default daemon: got %q", got)
	}
	conn.Close()
}

func TestSignalsExitZero(t *testing.T) {
	for _, sig := range []syscall.Signal{syscall.SIGTERM, syscall.SIGINT} {
		t.Run(sig.String(), func(t *testing.T) {
			p := startRelay(t, testRelayBin, testFakeDaemon)
			p.signal(sig)
			err, ok := p.waitExit(5 * time.Second)
			if !ok {
				t.Fatalf("relay did not exit within 5s of %v", sig)
			}
			if err != nil {
				t.Fatalf("relay exited non-zero after %v: %v\nlog:\n%s", sig, err, p.logString())
			}
			// The listener must be gone.
			if conn, err := net.DialTimeout("tcp4", p.addr(), 500*time.Millisecond); err == nil {
				conn.Close()
				t.Fatalf("relay still accepting after %v", sig)
			}
		})
	}
}

func TestCLIUsageAndErrors(t *testing.T) {
	runBin := func(args ...string) (string, error) {
		cmd := exec.Command(testRelayBin, args...)
		out, err := cmd.CombinedOutput()
		return string(out), err
	}

	out, err := runBin("--help")
	if err != nil {
		t.Fatalf("--help: %v\n%s", err, out)
	}
	if !strings.Contains(out, "Usage: rex-relay --port <port>") || !strings.Contains(out, "--daemon") {
		t.Fatalf("--help output missing usage:\n%s", out)
	}
	if out, err := runBin("-h"); err != nil || !strings.Contains(out, "Usage: rex-relay") {
		t.Fatalf("-h: err=%v\n%s", err, out)
	}

	for _, args := range [][]string{
		{},
		{"--port", "0"},
		{"--port", "65536"},
		{"--port", "-1"},
		{"--port", "abc"},
		{"--port", "1234", "extra"},
		{"--bogus"},
	} {
		out, err := runBin(args...)
		if err == nil {
			t.Fatalf("args %v: expected non-zero exit, got success:\n%s", args, out)
		}
		if !strings.Contains(out, "Usage: rex-relay") {
			t.Fatalf("args %v: expected usage text, got:\n%s", args, out)
		}
	}
}

func TestListenFailureExitsOne(t *testing.T) {
	// Occupy a port, then ask rex-relay to listen on it.
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port

	cmd := exec.Command(testRelayBin, "--port", strconv.Itoa(port))
	out, err := cmd.CombinedOutput()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("expected non-zero exit, got err=%v\n%s", err, out)
	}
	if exitErr.ExitCode() != 1 {
		t.Fatalf("expected exit code 1, got %d\n%s", exitErr.ExitCode(), out)
	}
	if !strings.Contains(string(out), "rex-relay:") {
		t.Fatalf("expected an error message on stderr, got:\n%s", out)
	}
}

// ---------------------------------------------------------------------------
// Unit tests for the pure helpers.

func TestValidToken(t *testing.T) {
	good := []string{"0", "a", "F", "deadBEEF", "0123456789abcdefABCDEF", strings.Repeat("a", 128)}
	for _, s := range good {
		if !validToken(s) {
			t.Errorf("validToken(%q) = false, want true", s)
		}
	}
	bad := []string{"", strings.Repeat("a", 129), "g", "0x12", "12 34", " abc", "abc\n", "abc\r", "dead-beef", "héllo"}
	for _, s := range bad {
		if validToken(s) {
			t.Errorf("validToken(%q) = true, want false", s)
		}
	}
}

type readOneByteAtATime struct {
	data []byte
	pos  int
}

func (r *readOneByteAtATime) Read(p []byte) (int, error) {
	// readPreamble must ask for exactly one byte at a time; anything else
	// could over-read past the newline.
	if len(p) != 1 {
		return 0, fmt.Errorf("read of %d bytes: preamble must be read one byte at a time", len(p))
	}
	if r.pos >= len(r.data) {
		return 0, io.EOF
	}
	p[0] = r.data[r.pos]
	r.pos++
	return 1, nil
}

func TestReadPreambleStopsAtNewline(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"PING\n", "PING"},
		{"PING\r\n", "PING"},
		{"deadbeef\nrest-of-stream", "deadbeef"},
		{"deadbeef\r\nrest\r\n", "deadbeef"},
		{"\n", ""},
		{"\r\n", ""},
		{strings.Repeat("a", maxPreambleBytes) + "\n", strings.Repeat("a", maxPreambleBytes)},
	}
	for _, tc := range cases {
		r := &readOneByteAtATime{data: []byte(tc.in)}
		got, err := readPreamble(r)
		if err != nil {
			t.Fatalf("readPreamble(%q): %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("readPreamble(%q) = %q, want %q", tc.in, got, tc.want)
		}
		// Everything after the newline must still be unread.
		consumedThroughNewline := strings.IndexByte(tc.in, '\n') + 1
		if r.pos != consumedThroughNewline {
			t.Fatalf("readPreamble(%q) consumed %d bytes, want %d (must not over-read)", tc.in, r.pos, consumedThroughNewline)
		}
	}

	r := &readOneByteAtATime{data: []byte(strings.Repeat("a", maxPreambleBytes+1) + "\n")}
	if _, err := readPreamble(r); !errors.Is(err, errPreambleTooLong) {
		t.Fatalf("overlong preamble: got err %v, want errPreambleTooLong", err)
	}
	empty := &readOneByteAtATime{}
	if _, err := readPreamble(empty); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("empty input: got err %v, want io.ErrUnexpectedEOF", err)
	}
}

func TestPrefixWriter(t *testing.T) {
	var buf strings.Builder
	w := &prefixWriter{dst: &buf, prefix: "[pi-env] "}
	// Partial lines arrive in pieces; only complete lines are flushed.
	if _, err := w.Write([]byte("one\ntw")); err != nil {
		t.Fatal(err)
	}
	if got := buf.String(); got != "[pi-env] one\n" {
		t.Fatalf("after first write: %q", got)
	}
	if _, err := w.Write([]byte("o\nthree")); err != nil {
		t.Fatal(err)
	}
	if got := buf.String(); got != "[pi-env] one\n[pi-env] two\n" {
		t.Fatalf("after second write: %q", got)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if got := buf.String(); got != "[pi-env] one\n[pi-env] two\n[pi-env] three\n" {
		t.Fatalf("after close: %q", got)
	}
	// Close with nothing buffered is a no-op.
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if got := buf.String(); got != "[pi-env] one\n[pi-env] two\n[pi-env] three\n" {
		t.Fatalf("after second close: %q", got)
	}
}
