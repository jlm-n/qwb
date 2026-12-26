package web

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"
)

const authRequestsPerMinute = 30

type authWindow struct {
	count int
	until time.Time
}

type authLimiter struct {
	mu      sync.Mutex
	peers   map[netip.Addr]authWindow
	global  authWindow
	sweepAt time.Time
}

func (limiter *authLimiter) allow(peer netip.Addr) bool {
	now := time.Now()
	limiter.mu.Lock()
	defer limiter.mu.Unlock()
	if !limiter.sweepAt.After(now) {
		for ip, window := range limiter.peers {
			if !window.until.After(now) {
				delete(limiter.peers, ip)
			}
		}
		limiter.sweepAt = now.Add(time.Minute)
	}
	if !limiter.global.until.After(now) {
		limiter.global = authWindow{until: now.Add(time.Minute)}
	}
	if limiter.global.count >= 300 {
		return false
	}
	window := limiter.peers[peer]
	if !window.until.After(now) {
		window = authWindow{until: now.Add(time.Minute)}
	}
	if window.count >= authRequestsPerMinute {
		return false
	}
	window.count++
	limiter.peers[peer] = window
	limiter.global.count++
	return true
}

func clientIP(request *http.Request, trusted []netip.Prefix) netip.Addr {
	peer := remoteIP(request)
	if !inNetworks(peer, trusted) {
		return peer.Unmap()
	}
	chain := strings.Split(strings.Join(request.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(chain) - 1; i >= 0; i-- {
		addr, err := netip.ParseAddr(strings.TrimSpace(chain[i]))
		if err != nil {
			return peer.Unmap()
		}
		if !inNetworks(addr, trusted) {
			return addr.Unmap()
		}
	}
	return peer.Unmap()
}

func remoteIP(request *http.Request) netip.Addr {
	host, _, _ := net.SplitHostPort(request.RemoteAddr)
	peer, _ := netip.ParseAddr(host)
	return peer.Unmap()
}

func inNetworks(addr netip.Addr, networks []netip.Prefix) bool {
	for _, prefix := range networks {
		if prefix.Contains(addr.Unmap()) {
			return true
		}
	}
	return false
}
