package web

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/auth"
)

type localDevelopmentAuth struct{}

func (localDevelopmentAuth) Session(*http.Request) (auth.User, bool) {
	return auth.User{ID: "qwb-local-development", Username: "local-dev", Name: "Local development", Role: "admin"}, true
}

func (mode localDevelopmentAuth) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/auth/get-session", func(w http.ResponseWriter, r *http.Request) {
		user, _ := mode.Session(r)
		now := time.Now().UTC()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"session": map[string]any{"id": user.ID, "userId": user.ID, "createdAt": now, "expiresAt": now.Add(24 * time.Hour)},
			"user": struct {
				auth.User
				LocalDevelopment bool `json:"localDevelopment"`
			}{User: user, LocalDevelopment: true},
		})
	})
	return mux
}

func isDirectLocalRequest(r *http.Request) bool {
	if !remoteIP(r).IsLoopback() {
		return false
	}
	for name := range r.Header {
		name = strings.ToLower(name)
		if name == "forwarded" || name == "x-real-ip" || name == "via" || strings.HasPrefix(name, "x-forwarded-") {
			return false
		}
	}
	return true
}
