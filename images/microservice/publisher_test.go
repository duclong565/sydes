package main

import (
	"testing"
	"time"
)

func TestKafkaPublisher_ShortBatchTimeout(t *testing.T) {
	p := NewKafkaPublisher("broker:9092", "t")
	if p.w.BatchTimeout != 10*time.Millisecond {
		t.Fatalf("BatchTimeout = %v, want 10ms", p.w.BatchTimeout)
	}
}
