package main

import (
	json "encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFetchUsageShapes(t *testing.T) {
	cases := []struct {
		name, body                     string
		fiveUtil, fiveReset, sevenUtil string
	}{
		{
			name:      "with five_hour",
			body:      `{"five_hour":{"utilization":42.0,"resets_at":"2026-01-01T05:00:00+00:00"},"seven_day":{"utilization":25.0,"resets_at":"2026-01-02T00:00:00+00:00"}}`,
			fiveUtil:  "42.0",
			fiveReset: "2026-01-01T05:00:00+00:00",
			sevenUtil: "25.0",
		},
		{
			name:      "five_hour null",
			body:      `{"five_hour":null,"seven_day":{"utilization":25.0,"resets_at":"2026-01-02T00:00:00+00:00"},"limits":[]}`,
			sevenUtil: "25.0",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Write([]byte(c.body))
			}))
			defer srv.Close()
			defer func(old string) { usageURL = old }(usageURL)
			usageURL = srv.URL

			dir := t.TempDir()
			creds := filepath.Join(dir, ".credentials.json")
			if err := os.WriteFile(creds, []byte(`{"claudeAiOauth":{"accessToken":"x"}}`), 0o600); err != nil {
				t.Fatal(err)
			}
			u := fetchUsage(creds, filepath.Join(dir, "usage-cache.json"))
			if u.auth != "ok" || u.fiveUtil != c.fiveUtil || u.fiveReset != c.fiveReset || u.sevenUtil != c.sevenUtil {
				t.Errorf("got auth=%q five=%q/%q seven=%q, want ok five=%q/%q seven=%q",
					u.auth, u.fiveUtil, u.fiveReset, u.sevenUtil, c.fiveUtil, c.fiveReset, c.sevenUtil)
			}
		})
	}
}

func TestNextBackoff(t *testing.T) {
	cases := []struct {
		prev       time.Duration
		retryAfter string
		want       time.Duration
	}{
		{0, "", usageBackoffMin},
		{2 * time.Minute, "", 4 * time.Minute},
		{20 * time.Minute, "", usageBackoffMax},
		{0, "300", 5 * time.Minute},
		{0, "10", usageBackoffMin},
		{0, "86400", usageBackoffMax},
		{4 * time.Minute, "garbage", 8 * time.Minute},
	}
	for _, c := range cases {
		if got := nextBackoff(c.prev, c.retryAfter); got != c.want {
			t.Errorf("nextBackoff(%v, %q) = %v, want %v", c.prev, c.retryAfter, got, c.want)
		}
	}
}

func TestFetchUsageBacksOffOn429(t *testing.T) {
	hits, status := 0, http.StatusTooManyRequests
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits++
		if status == http.StatusTooManyRequests {
			w.Header().Set("Retry-After", "300")
			w.WriteHeader(status)
			return
		}
		w.Write([]byte(`{"five_hour":null,"seven_day":{"utilization":25.0}}`))
	}))
	defer srv.Close()
	defer func(old string) { usageURL = old }(usageURL)
	usageURL = srv.URL

	dir := t.TempDir()
	creds := filepath.Join(dir, ".credentials.json")
	cacheFile := filepath.Join(dir, "usage-cache.json")
	if err := os.WriteFile(creds, []byte(`{"claudeAiOauth":{"accessToken":"x"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	readCache := func() usageCache {
		var c usageCache
		b, err := os.ReadFile(cacheFile)
		if err != nil || json.Unmarshal(b, &c) != nil {
			t.Fatalf("unreadable cache: %v", err)
		}
		return c
	}

	if u := fetchUsage(creds, cacheFile); u.auth != "rate_limited" || hits != 1 {
		t.Fatalf("first call: auth=%q hits=%d, want rate_limited/1", u.auth, hits)
	}
	if c := readCache(); c.Backoff != 300 || c.RetryAt < time.Now().Add(299*time.Second).Unix() {
		t.Fatalf("backoff not recorded: %+v", c)
	}
	if u := fetchUsage(creds, cacheFile); u.auth != "rate_limited" || hits != 1 {
		t.Fatalf("during backoff: auth=%q hits=%d, want rate_limited/1 (no request)", u.auth, hits)
	}

	c := readCache()
	c.RetryAt = time.Now().Add(-time.Second).Unix()
	b, _ := json.Marshal(c)
	os.WriteFile(cacheFile, b, 0o600)
	status = http.StatusOK
	if u := fetchUsage(creds, cacheFile); u.auth != "ok" || u.sevenUtil != "25.0" || hits != 2 {
		t.Fatalf("after backoff: auth=%q seven=%q hits=%d, want ok/25.0/2", u.auth, u.sevenUtil, hits)
	}
	if c := readCache(); c.Backoff != 0 || c.RetryAt != 0 {
		t.Fatalf("backoff not cleared on success: %+v", c)
	}
}

func TestCacheWriteTTLPricing(t *testing.T) {
	r, _, ok := parseLine([]byte(`{"type":"assistant","timestamp":"2026-01-07T12:00:00Z","message":{"model":"claude-opus-5-5","usage":{"cache_creation_input_tokens":300,"cache_creation":{"ephemeral_5m_input_tokens":100,"ephemeral_1h_input_tokens":200}}}}`))
	if !ok || r.CW != 300 || r.CW1h != 200 || r.total() != 300 {
		t.Fatalf("parsed %+v ok=%v", r, ok)
	}
	pr := &pricing{Models: map[string]price{"opus": {Input: 4, CacheWrite: 5}}}
	day, _ := time.Parse("2006-01-02", r.Date)
	s := aggregate([]rec{r}, calendar(day), pr)
	const want = 100*5 + 200*8
	if s.todayCost != want || s.periods[0].cost[3] != want {
		t.Errorf("cost = %v / %v, want %v", s.todayCost, s.periods[0].cost[3], want)
	}
}
