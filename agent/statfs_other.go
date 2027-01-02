//go:build !linux

package main

// The agent only runs on Linux: elsewhere it builds for its tests.
func statfs(string) (d Disk, err error) { return d, errText("Linux only") }
