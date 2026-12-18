package main

import "golang.org/x/sys/unix"

func statfs(path string) (used, total uint64, ok bool) {
	var st unix.Statfs_t
	if unix.Statfs(path, &st) != nil {
		return 0, 0, false
	}
	size := uint64(st.Frsize)
	if size == 0 {
		size = uint64(st.Bsize)
	}
	used, total = dfSpace(st.Blocks, st.Bfree, st.Bavail, size)
	return used, total, true
}
