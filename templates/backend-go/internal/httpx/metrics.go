package httpx

import (
	"fmt"
	"io"
	"net/http"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
)

// The metrics are few and written in the Prometheus text format by hand: a
// client library would bring a dependency tree larger than the service.

var durationBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

type histogram struct {
	counts []uint64 // per bucket, not cumulative
	sum    float64
	total  uint64
}

var metrics = struct {
	mu        sync.Mutex
	faults    map[string]uint64
	durations map[[2]string]*histogram // route, status
}{
	faults:    map[string]uint64{},
	durations: map[[2]string]*histogram{},
}

// CountFault bumps the fault counter for work outside a request; the caller logs.
func CountFault(class string) {
	metrics.mu.Lock()
	metrics.faults[class]++
	metrics.mu.Unlock()
}

// FaultCount reads the counter for one class.
func FaultCount(class string) float64 {
	metrics.mu.Lock()
	defer metrics.mu.Unlock()
	return float64(metrics.faults[class])
}

func observe(route, status string, seconds float64) {
	metrics.mu.Lock()
	defer metrics.mu.Unlock()
	k := [2]string{route, status}
	h := metrics.durations[k]
	if h == nil {
		h = &histogram{counts: make([]uint64, len(durationBuckets))}
		metrics.durations[k] = h
	}
	for i, le := range durationBuckets {
		if seconds <= le {
			h.counts[i]++
			break
		}
	}
	h.sum += seconds
	h.total++
}

// MetricsHandler is served on the internal address only: route names and
// fault counts are no business of the outside world.
func MetricsHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		writeMetrics(w)
	})
}

func writeMetrics(w io.Writer) {
	metrics.mu.Lock()
	defer metrics.mu.Unlock()

	_, _ = fmt.Fprint(w, "# HELP app_faults_total Server faults by class.\n# TYPE app_faults_total counter\n")
	classes := make([]string, 0, len(metrics.faults))
	for c := range metrics.faults {
		classes = append(classes, c)
	}
	sort.Strings(classes)
	for _, c := range classes {
		_, _ = fmt.Fprintf(w, "app_faults_total{class=\"%s\"} %d\n", escapeLabel(c), metrics.faults[c])
	}

	const name = "app_http_request_duration_seconds"
	_, _ = fmt.Fprintf(w, "# HELP %s Request duration by route pattern and status.\n# TYPE %s histogram\n", name, name)
	keys := make([][2]string, 0, len(metrics.durations))
	for k := range metrics.durations {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i][0] != keys[j][0] {
			return keys[i][0] < keys[j][0]
		}
		return keys[i][1] < keys[j][1]
	})
	for _, k := range keys {
		h := metrics.durations[k]
		labels := fmt.Sprintf("route=\"%s\",status=\"%s\"", escapeLabel(k[0]), escapeLabel(k[1]))
		var cum uint64
		for i, le := range durationBuckets {
			cum += h.counts[i]
			_, _ = fmt.Fprintf(w, "%s_bucket{%s,le=\"%s\"} %d\n", name, labels, strconv.FormatFloat(le, 'g', -1, 64), cum)
		}
		_, _ = fmt.Fprintf(w, "%s_bucket{%s,le=\"+Inf\"} %d\n", name, labels, h.total)
		_, _ = fmt.Fprintf(w, "%s_sum{%s} %s\n", name, labels, strconv.FormatFloat(h.sum, 'g', -1, 64))
		_, _ = fmt.Fprintf(w, "%s_count{%s} %d\n", name, labels, h.total)
	}

	_, _ = fmt.Fprintf(w, "# HELP go_goroutines Number of goroutines.\n# TYPE go_goroutines gauge\ngo_goroutines %d\n", runtime.NumGoroutine())
}

var labelEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)

func escapeLabel(s string) string { return labelEscaper.Replace(s) }

// Measure records duration by chi route pattern, never by raw path: raw paths
// carry ids and tokens and blow up the label set.
func Measure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)

		route := "unmatched"
		if rc := chi.RouteContext(r.Context()); rc != nil && rc.RoutePattern() != "" {
			route = rc.RoutePattern()
		}
		observe(route, strconv.Itoa(sw.status), time.Since(start).Seconds())
	})
}

type statusWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wroteHeader {
		w.status, w.wroteHeader = code, true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	w.wroteHeader = true
	return w.ResponseWriter.Write(b)
}

// Unwrap lets http.ResponseController reach Flush and deadlines underneath.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
