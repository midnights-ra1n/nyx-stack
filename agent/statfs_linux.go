package main

import "golang.org/x/sys/unix"

// statfs fills the space and the inodes of a mounted file system.
func statfs(path string) (d Disk, err error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return d, err
	}
	size := uint64(st.Frsize)
	if size == 0 {
		size = uint64(st.Bsize)
	}
	d.Used, d.Total = dfSpace(st.Blocks, st.Bfree, st.Bavail, size)
	d.InodesUsed, d.InodesTotal = sub(st.Files, st.Ffree), st.Files
	return d, nil
}
