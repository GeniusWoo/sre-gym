// demo-app: A minimal HTTP microservice used as a chaos experiment target.
//
// Endpoints:
//   GET  /              — homepage with service info
//   GET  /healthz       — liveness probe
//   GET  /readyz        — readiness probe
//   GET  /api/orders    — simulated order list (with artificial latency)
//   POST /api/orders    — simulated order creation
//   GET  /api/products  — simulated product catalog
//   GET  /metrics       — Prometheus metrics (request count, latency histogram)
//
// The app is intentionally simple so that Chaos Mesh experiments (network
// delay, pod kill, CPU stress) produce visible, observable effects.

package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"os"
	"sync/atomic"
	"time"
)

var (
	requestCount atomic.Int64
	startTime    = time.Now()
	version      = "1.0.0"
	hostname, _  = os.Hostname()
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", handleIndex)
	mux.HandleFunc("/healthz", handleHealthz)
	mux.HandleFunc("/readyz", handleReadyz)
	mux.HandleFunc("/api/orders", handleOrders)
	mux.HandleFunc("/api/products", handleProducts)
	mux.HandleFunc("/metrics", handleMetrics)

	log.Printf("demo-app %s starting on :%s (host=%s)", version, port, hostname)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		log.Fatal(err)
	}
}

func handleIndex(w http.ResponseWriter, r *http.Request) {
	requestCount.Add(1)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"service":  "demo-app",
		"version":  version,
		"hostname": hostname,
		"uptime":   time.Since(startTime).String(),
		"requests": requestCount.Load(),
	})
}

func handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "ok")
}

func handleReadyz(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "ready")
}

func handleOrders(w http.ResponseWriter, r *http.Request) {
	requestCount.Add(1)

	// Simulate some processing latency (50–200ms)
	delay := time.Duration(50+rand.Intn(150)) * time.Millisecond
	time.Sleep(delay)

	if r.Method == http.MethodPost {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		json.NewEncoder(w).Encode(map[string]any{
			"order_id": fmt.Sprintf("ORD-%d", time.Now().UnixMilli()),
			"status":   "created",
			"host":     hostname,
		})
		return
	}

	// GET — return sample orders
	orders := []map[string]any{
		{"order_id": "ORD-1001", "product": "SRE Handbook", "qty": 2, "status": "shipped"},
		{"order_id": "ORD-1002", "product": "Chaos Monkey Plush", "qty": 1, "status": "processing"},
		{"order_id": "ORD-1003", "product": "Kubernetes Stickers", "qty": 10, "status": "delivered"},
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"orders":         orders,
		"response_time":  delay.String(),
		"served_by":      hostname,
	})
}

func handleProducts(w http.ResponseWriter, r *http.Request) {
	requestCount.Add(1)
	products := []map[string]any{
		{"id": "P001", "name": "SRE Handbook", "price": 45.99, "stock": 120},
		{"id": "P002", "name": "Chaos Monkey Plush", "price": 19.99, "stock": 50},
		{"id": "P003", "name": "Kubernetes Stickers", "price": 5.99, "stock": 500},
		{"id": "P004", "name": "Prometheus T-Shirt", "price": 29.99, "stock": 80},
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"products":  products,
		"served_by": hostname,
	})
}

func handleMetrics(w http.ResponseWriter, r *http.Request) {
	uptime := time.Since(startTime).Seconds()
	w.Header().Set("Content-Type", "text/plain")
	fmt.Fprintf(w, "# HELP demo_app_requests_total Total HTTP requests.\n")
	fmt.Fprintf(w, "# TYPE demo_app_requests_total counter\n")
	fmt.Fprintf(w, "demo_app_requests_total{host=\"%s\"} %d\n", hostname, requestCount.Load())
	fmt.Fprintf(w, "# HELP demo_app_uptime_seconds Uptime in seconds.\n")
	fmt.Fprintf(w, "# TYPE demo_app_uptime_seconds gauge\n")
	fmt.Fprintf(w, "demo_app_uptime_seconds{host=\"%s\"} %.1f\n", hostname, uptime)
}
