package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"
)

// RandSource is the minimal randomness surface the handler needs. Injected so
// tests can make latency and error rolls deterministic.
type RandSource interface {
	Float64() float64
	Intn(n int) int
}

// Publisher publishes one event per successful request when configured.
// Injected so tests can use a fake.
type Publisher interface {
	Publish(ctx context.Context, value []byte) error
}

// Server wires config, randomness, metrics, and an upstream HTTP client into the
// request handlers.
type Server struct {
	cfg       Config
	rand      RandSource
	metrics   *Metrics
	client    *http.Client
	publisher Publisher
	failures  *Failures
	accepted  chan struct{} // nil = no limit; holds those being handled and those in line
	places    chan struct{} // those being handled
}

// NewServer constructs a Server with a 2s upstream timeout.
func NewServer(cfg Config, rnd RandSource, metrics *Metrics, publisher Publisher) *Server {
	s := &Server{
		cfg:       cfg,
		rand:      rnd,
		metrics:   metrics,
		client:    &http.Client{Timeout: 2 * time.Second},
		publisher: publisher,
		failures:  NewFailures(),
	}
	if cfg.Concurrency > 0 {
		s.places = make(chan struct{}, cfg.Concurrency)
		s.accepted = make(chan struct{}, 2*cfg.Concurrency) // the line is as long as there are places
	}
	return s
}

// Routes returns the HTTP handler. Uses Go 1.22+ method patterns.
func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /", s.handleRoot)
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.Handle("GET /metrics", s.metrics.Handler())
	return mux
}

// delayMs is the simulated processing time: base latency + jitter + per-KB body cost.
func delayMs(cfg Config, bytes int64, jitter int) float64 {
	return float64(cfg.LatencyMS) + float64(jitter) + float64(bytes)/1024.0*cfg.MsPerKb
}

// statusGaveUp marks a caller that hung up while in line (nginx's 499).
const statusGaveUp = 499

// takePlace waits in line for a free place. false = the caller gave up.
func (s *Server) takePlace(ctx context.Context) bool {
	start := time.Now()
	s.metrics.Waiting.Inc()
	defer func() {
		s.metrics.Waiting.Dec()
		s.metrics.LineWait.Add(time.Since(start).Seconds())
	}()
	select {
	case s.places <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

func (s *Server) handleRoot(w http.ResponseWriter, r *http.Request) {
	if s.accepted != nil {
		select {
		case s.accepted <- struct{}{}:
			defer func() { <-s.accepted }()
		default:
			s.failures.Add("requests turned away, every place and the line were full", strconv.Itoa(http.StatusTooManyRequests))
			s.respond(w, http.StatusTooManyRequests, map[string]string{"error": "full"})
			return
		}
	}

	s.metrics.InFlight.Inc()
	defer s.metrics.InFlight.Dec()

	start := time.Now()
	defer func() { s.metrics.Duration.Observe(time.Since(start).Seconds()) }()

	// Read first: Go notices a caller that hangs up only once the body is read.
	n, _ := io.Copy(io.Discard, r.Body)

	// A place is kept until the answer is sent, also while waiting for another service or Kafka.
	if s.places != nil {
		if !s.takePlace(r.Context()) {
			s.respond(w, statusGaveUp, map[string]string{"error": "caller gave up"})
			return
		}
		defer func() { <-s.places }()
	}

	jitter := 0
	if s.cfg.JitterMS > 0 {
		jitter = s.rand.Intn(s.cfg.JitterMS + 1)
	}
	time.Sleep(time.Duration(delayMs(s.cfg, n, jitter) * float64(time.Millisecond)))

	if s.rand.Float64() < s.cfg.ErrorRate {
		s.respond(w, http.StatusInternalServerError, map[string]string{"error": "injected"})
		return
	}

	if s.cfg.UpstreamHTTP != "" {
		// Body intentionally dropped — this is a traffic simulator, not a proxy.
		sent := time.Now()
		resp, err := s.client.Post(s.cfg.UpstreamHTTP, "application/json", http.NoBody)
		s.metrics.DownstreamWait.Add(time.Since(sent).Seconds())
		if err != nil || resp.StatusCode >= 400 {
			if resp != nil {
				resp.Body.Close()
			}
			s.respond(w, http.StatusBadGateway, map[string]string{"error": "upstream"})
			return
		}
		resp.Body.Close()
	}

	if s.publisher != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		payload := []byte(fmt.Sprintf(`{"ts":%d}`, time.Now().UnixMilli()))
		sent := time.Now()
		err := s.publisher.Publish(ctx, payload)
		s.metrics.DownstreamWait.Add(time.Since(sent).Seconds())
		if err != nil {
			s.respond(w, http.StatusServiceUnavailable, map[string]string{"error": "publish"})
			return
		}
	}

	s.respond(w, http.StatusOK, map[string]bool{"ok": true})
}

// failedAt says whose failure it was; a plain 500 is the service's own.
var failedAt = map[int]string{
	http.StatusBadGateway:         " at the service it calls",
	http.StatusServiceUnavailable: " to reach Kafka",
}

// respond records the status counter then writes the JSON body.
func (s *Server) respond(w http.ResponseWriter, status int, body any) {
	s.metrics.Requests.WithLabelValues(strconv.Itoa(status)).Inc()
	if status >= 500 {
		s.failures.Add("requests failed"+failedAt[status], strconv.Itoa(status))
	}
	writeJSON(w, status, body)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
