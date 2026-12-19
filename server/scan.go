package main

import (
	"bytes"
	"crypto/rand"
	"errors"
	"net"
	"net/netip"
	"slices"
	"time"

	"golang.org/x/net/icmp"
	"golang.org/x/net/ipv4"
)

// pingAll sends one ICMP echo to each IPv4 address, and gives those that answer within wait.
func pingAll(targets []netip.Addr, wait time.Duration) ([]netip.Addr, error) {
	// The unprivileged socket first, as the server has no right to open a raw one.
	c, err := icmp.ListenPacket("udp4", "0.0.0.0")
	to := func(ip netip.Addr) net.Addr { return &net.UDPAddr{IP: ip.AsSlice()} }
	if err != nil {
		raw, e := icmp.ListenPacket("ip4:icmp", "0.0.0.0")
		if e != nil {
			return nil, errors.Join(err, e)
		}
		c, to = raw, func(ip netip.Addr) net.Addr { return &net.IPAddr{IP: ip.AsSlice()} }
	}
	defer c.Close()
	// Random, so that the answer to another program's ping is not taken for ours.
	mark := make([]byte, 16)
	rand.Read(mark)
	go func() {
		for i, ip := range targets {
			m := icmp.Message{Type: ipv4.ICMPTypeEcho, Body: &icmp.Echo{ID: i + 1, Seq: 1, Data: mark}}
			if b, err := m.Marshal(nil); err == nil {
				c.WriteTo(b, to(ip)) // an address without a route is one that does not answer
			}
		}
	}()
	if err := c.SetReadDeadline(time.Now().Add(wait)); err != nil {
		return nil, err
	}
	alive := map[netip.Addr]bool{}
	buf := make([]byte, 1500)
	for {
		n, from, err := c.ReadFrom(buf)
		if err != nil {
			break // the deadline
		}
		m, err := icmp.ParseMessage(1, buf[:n])
		if err != nil || m.Type != ipv4.ICMPTypeEchoReply {
			continue
		}
		e, ok := m.Body.(*icmp.Echo)
		if !ok || !bytes.Equal(e.Data, mark) {
			continue
		}
		host, _, err := net.SplitHostPort(from.String())
		if err != nil {
			host = from.String()
		}
		if ip, err := netip.ParseAddr(host); err == nil {
			alive[ip] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(targets), func(ip netip.Addr) bool { return !alive[ip] }), nil
}
