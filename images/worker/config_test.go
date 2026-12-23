package main

import "testing"

func TestFromEnv_Valid(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "kafka:9092")
	t.Setenv("SUBSCRIBE_TOPIC", " order-events ")
	t.Setenv("LATENCY_MS", "20")
	t.Setenv("ERROR_RATE", "0.1")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.KafkaBroker != "kafka:9092" {
		t.Errorf("broker = %q", cfg.KafkaBroker)
	}
	if cfg.SubscribeTopic != "order-events" {
		t.Errorf("topic = %q", cfg.SubscribeTopic)
	}
	if cfg.LatencyMS != 20 || cfg.ErrorRate != 0.1 {
		t.Errorf("cfg = %+v", cfg)
	}
}

func TestFromEnv_RequiresTopics(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "kafka:9092")
	t.Setenv("SUBSCRIBE_TOPIC", "")
	if _, err := FromEnv(); err == nil {
		t.Fatal("expected error: SUBSCRIBE_TOPIC required")
	}
}

func TestFromEnv_RequiresBroker(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "")
	t.Setenv("SUBSCRIBE_TOPIC", "order-events")
	if _, err := FromEnv(); err == nil {
		t.Fatal("expected error: KAFKA_BROKER required")
	}
}

func TestFromEnv_InvalidErrorRate(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "kafka:9092")
	t.Setenv("SUBSCRIBE_TOPIC", "x")
	t.Setenv("ERROR_RATE", "2.0")
	if _, err := FromEnv(); err == nil {
		t.Fatal("expected error for ERROR_RATE=2.0")
	}
}

func TestFromEnv_ParsesDBURL(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "kafka:9092")
	t.Setenv("SUBSCRIBE_TOPIC", "x")
	t.Setenv("DB_URL", "postgres://postgres:sds@orders-db:5432/postgres?sslmode=disable")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.DBURL != "postgres://postgres:sds@orders-db:5432/postgres?sslmode=disable" {
		t.Errorf("DBURL = %q", cfg.DBURL)
	}
}

func TestFromEnv_EmptyDBURL(t *testing.T) {
	t.Setenv("KAFKA_BROKER", "kafka:9092")
	t.Setenv("SUBSCRIBE_TOPIC", "x")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.DBURL != "" {
		t.Errorf("expected empty DBURL, got %q", cfg.DBURL)
	}
}
