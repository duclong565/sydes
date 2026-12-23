package main

import (
	"context"
	"log"
	"sort"
	"sync"
	"time"
)

// Failures turns many failures into at most one log line per second and kind.
type Failures struct {
	mu     sync.Mutex
	counts map[string]int
	detail map[string]string
}

func NewFailures() *Failures {
	return &Failures{counts: map[string]int{}, detail: map[string]string{}}
}

// Add counts one failure. what reads after the number, e.g. "requests failed";
// detail is the latest reason.
func (f *Failures) Add(what, detail string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.counts[what]++
	f.detail[what] = detail
}

// Flush logs and clears what was counted since the last call.
func (f *Failures) Flush() {
	f.mu.Lock()
	counts, detail := f.counts, f.detail
	f.counts, f.detail = map[string]int{}, map[string]string{}
	f.mu.Unlock()

	kinds := make([]string, 0, len(counts))
	for k := range counts {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, k := range kinds {
		log.Printf("error: %d %s in the last second (%s)", counts[k], k, detail[k])
	}
}

// Run flushes every second, and once more when ctx ends.
func (f *Failures) Run(ctx context.Context) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			f.Flush()
			return
		case <-t.C:
			f.Flush()
		}
	}
}
