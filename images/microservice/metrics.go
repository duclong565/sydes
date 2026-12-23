package main

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics holds the app's Prometheus collectors and a private registry so tests
// stay isolated from the global default registry.
type Metrics struct {
	reg            *prometheus.Registry
	Requests       *prometheus.CounterVec
	Duration       prometheus.Histogram
	InFlight       prometheus.Gauge
	DownstreamWait prometheus.Counter // part of Duration spent waiting on others
	Waiting        prometheus.Gauge   // part of InFlight still in line for a place
	LineWait       prometheus.Counter // part of Duration spent in that line
}

// NewMetrics builds and registers all collectors, including Go/process baseline
// metrics.
func NewMetrics() *Metrics {
	reg := prometheus.NewRegistry()
	m := &Metrics{
		reg: reg,
		Requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "http_requests_total",
			Help: "Total HTTP requests by response status code.",
		}, []string{"status"}),
		Duration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "http_request_duration_seconds",
			Help:    "HTTP request handler duration in seconds.",
			Buckets: prometheus.DefBuckets,
		}),
		InFlight: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "http_in_flight_requests",
			Help: "Number of in-flight HTTP requests.",
		}),
		DownstreamWait: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "downstream_wait_seconds_total",
			Help: "Seconds spent waiting for the upstream call and the Kafka publish.",
		}),
		Waiting: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "http_waiting_requests",
			Help: "Accepted requests still in line for a free place.",
		}),
		LineWait: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "line_wait_seconds_total",
			Help: "Seconds accepted requests spent in line for a free place.",
		}),
	}
	reg.MustRegister(m.Requests, m.Duration, m.InFlight, m.DownstreamWait, m.Waiting, m.LineWait)
	// Report 0 from the start: a reader must be able to tell "none yet" from "could not read".
	for _, status := range []string{"200", "500", "502", "503", "429", "499"} {
		m.Requests.WithLabelValues(status)
	}
	reg.MustRegister(collectors.NewGoCollector())
	reg.MustRegister(collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	return m
}

// Handler serves the Prometheus exposition format for this registry.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.reg, promhttp.HandlerOpts{})
}
