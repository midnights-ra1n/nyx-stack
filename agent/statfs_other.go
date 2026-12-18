//go:build !linux

package main

// The agent only runs on Linux: elsewhere it builds for its tests.
func statfs(string) (used, total uint64, ok bool) { return 0, 0, false }
