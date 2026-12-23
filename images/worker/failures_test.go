package main

import (
	"bytes"
	"log"
	"os"
	"strings"
	"testing"
)

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	return &buf
}

func TestFailures_OneLinePerKind(t *testing.T) {
	buf := captureLog(t)
	f := NewFailures()
	for i := 0; i < 40; i++ {
		f.Add("requests failed", "500")
	}
	f.Add("writes failed", "boom")
	f.Flush()
	f.Flush() // nothing new: must stay silent
	out := buf.String()
	if strings.Count(out, "\n") != 2 ||
		!strings.Contains(out, "error: 40 requests failed in the last second (500)") ||
		!strings.Contains(out, "error: 1 writes failed in the last second (boom)") {
		t.Errorf("unexpected log:\n%s", out)
	}
}
