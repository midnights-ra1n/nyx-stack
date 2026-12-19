package main

import "golang.org/x/sys/unix"

// statfs fills the space and the inodes of a mounted file system.
func statfs(path string) (d Disk, ok bool) {
	var st unix.Statfs_t
	if unix.Statfs(path, &st) != nil {
		return d, false
	}
	size := uint64(st.Frsize)
	if size == 0 {
		size = uint64(st.Bsize)
	}
	d.Used, d.Total = dfSpace(st.Blocks, st.Bfree, st.Bavail, size)
	d.InodesUsed, d.InodesTotal = sub(st.Files, st.Ffree), st.Files
	return d, true
}
