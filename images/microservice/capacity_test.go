package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// gate is a downstream service that answers only when told to.
type gate struct {
	*httptest.Server
	inside chan struct{}
	open   chan struct{}
}

func newGate(t *testing.T) *gate {
	g := &gate{inside: make(chan struct{}, 16), open: make(chan struct{})}
	g.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		g.inside <- struct{}{}
		<-g.open
	}))
	t.Cleanup(g.Close)
	return g
}

func metricsText(s *Server) string {
	rec := httptest.NewRecorder()
	s.Routes().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return rec.Body.String()
}

func waitFor(t *testing.T, s *Server, line string) {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if strings.Contains(metricsText(s), line+"\n") {
			return
		}
	}
	t.Fatalf("metrics never showed %q:\n%s", line, metricsText(s))
}

func TestCapacity_LineThenRefusal(t *testing.T) {
	g := newGate(t)
	s := newTestServer(Config{Concurrency: 1, UpstreamHTTP: g.URL}, stubRand{float: 1})
	codes := make(chan int, 2)
	send := func() { codes <- post(s).Code }

	go send()
	<-g.inside // the first one keeps its place while it waits for the service it called
	go send()
	waitFor(t, s, "http_waiting_requests 1")

	if got := post(s).Code; got != http.StatusTooManyRequests {
		t.Fatalf("third request = %d, want 429", got)
	}
	time.Sleep(30 * time.Millisecond)
	close(g.open)
	if a, b := <-codes, <-codes; a != http.StatusOK || b != http.StatusOK {
		t.Fatalf("accepted requests = %d and %d, want 200", a, b)
	}

	waitFor(t, s, "http_waiting_requests 0")
	text := metricsText(s)
	for _, want := range []string{
		`http_requests_total{status="200"} 2`,
		`http_requests_total{status="429"} 1`,
		"http_request_duration_seconds_count 2", // a refusal is no work, so it must not pull the average down
		"http_in_flight_requests 0",
	} {
		if !strings.Contains(text, want+"\n") {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(text, "line_wait_seconds_total 0\n") {
		t.Error("time in line was not counted")
	}
}

func TestCapacity_CallerThatGivesUpLeavesTheLine(t *testing.T) {
	g := newGate(t)
	s := newTestServer(Config{Concurrency: 1, UpstreamHTTP: g.URL}, stubRand{float: 1})
	srv := httptest.NewServer(s.Routes())
	defer srv.Close()

	var wg sync.WaitGroup
	call := func(ctx context.Context) {
		defer wg.Done()
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, srv.URL, strings.NewReader("{}"))
		if res, err := http.DefaultClient.Do(req); err == nil {
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
		}
	}
	wg.Add(2)
	go call(context.Background())
	<-g.inside
	ctx, giveUp := context.WithCancel(context.Background())
	go call(ctx)
	waitFor(t, s, "http_waiting_requests 1")
	giveUp()
	waitFor(t, s, `http_requests_total{status="499"} 1`)
	waitFor(t, s, "http_waiting_requests 0")

	wg.Add(1)
	go call(context.Background()) // the place in line is free again
	waitFor(t, s, "http_waiting_requests 1")
	close(g.open)
	wg.Wait()
	waitFor(t, s, `http_requests_total{status="200"} 2`)
}

func TestCapacity_NoLimitNeverRefuses(t *testing.T) {
	s := newTestServer(Config{LatencyMS: 20}, stubRand{float: 1})
	var wg sync.WaitGroup
	for range 200 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if code := post(s).Code; code != http.StatusOK {
				t.Errorf("code = %d", code)
			}
		}()
	}
	wg.Wait()
}

func TestUpstreamRefusalIsAFailedCall(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTooManyRequests) }))
	defer up.Close()
	s := newTestServer(Config{UpstreamHTTP: up.URL}, stubRand{float: 1})
	if got := post(s).Code; got != http.StatusBadGateway {
		t.Fatalf("code = %d, want 502", got)
	}
}

func TestConcurrencyFromEnv(t *testing.T) {
	t.Setenv("CONCURRENCY", "4")
	if cfg, err := FromEnv(); err != nil || cfg.Concurrency != 4 {
		t.Fatalf("cfg = %+v, err = %v", cfg, err)
	}
	for _, bad := range []string{"-1", "x", "1001"} {
		t.Setenv("CONCURRENCY", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("CONCURRENCY=%s was accepted", bad)
		}
	}
}
