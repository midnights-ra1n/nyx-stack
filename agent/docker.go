package main

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Docker, over its socket. The figures of the containers come from their cgroups, as Docker's
// own do: one request lists them all, instead of one more for each, every minute.

const dockerSocket = "/var/run/docker.sock"

var dockerHTTP = &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{
	MaxIdleConns: 1, IdleConnTimeout: 10 * time.Second,
	DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", dockerSocket)
	},
}}

func dockerCall(method, path string) (int, []byte, error) {
	req, err := http.NewRequest(method, "http://docker"+path, nil)
	if err != nil {
		return 0, nil, err
	}
	res, err := dockerHTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	return res.StatusCode, body, err
}

func dockerGet(path string, into any) bool {
	status, body, err := dockerCall("GET", path)
	return err == nil && status == 200 && decode(string(body), into)
}

type dockerContainer struct {
	ID, Image, ImageID, State, Status string
	Names                             []string
	Ports                             []struct {
		IP, Type   string
		PublicPort uint16
	}
}

func (c dockerContainer) name() string {
	if len(c.Names) == 0 {
		return ""
	}
	return strings.TrimPrefix(c.Names[0], "/")
}

func (c dockerContainer) short() string { return c.ID[:min(len(c.ID), 12)] }

// dockerUse is the CPU a container has used, in ns, and when it was read.
type dockerUse struct {
	cpu uint64
	at  time.Time
}

type docker struct {
	before map[string]dockerUse
	// `repository@sha256:…` of each image in use, by image ID.
	digests map[string][]string
}

// More running containers than this are listed without figures where each costs a request.
const maxStats = 60

// containers with what the running ones use, nil without Docker. CPU needs two readings, so the
// first is 0.
func (d *docker) containers(memTotal uint64) []Container {
	var l []dockerContainer
	if !exists(dockerSocket) || !dockerGet("/containers/json?all=1", &l) {
		return nil
	}
	// The images are only listed when one was pulled or built since the last time.
	if slices.ContainsFunc(l, func(c dockerContainer) bool { _, known := d.digests[c.ImageID]; return !known }) {
		var images []struct {
			ID          string
			RepoDigests []string
		}
		dockerGet("/images/json", &images)
		d.digests = map[string][]string{}
		for _, c := range l {
			d.digests[c.ImageID] = nil // also one that is gone, not to look for it each time
		}
		for _, i := range images {
			if _, used := d.digests[i.ID]; used {
				d.digests[i.ID] = i.RepoDigests
			}
		}
	}
	now := map[string]dockerUse{}
	out := make([]Container, 0, len(l))
	asked := 0
	for _, c := range l {
		r := Container{Name: c.name(), Image: c.Image, State: c.State, Status: c.Status, ID: c.short(), Digest: digestOf(c.Image, d.digests[c.ImageID])}
		if c.State == "running" {
			u, ok := r.fromCgroup(c.ID, memTotal)
			if !ok && asked < maxStats {
				asked++
				u, ok = r.fromAPI(c.ID)
			}
			if ok {
				now[c.ID] = u
				if b, seen := d.before[c.ID]; seen && u.cpu >= b.cpu && u.at.After(b.at) {
					r.CPUPct = float32(float64(u.cpu-b.cpu) / float64(u.at.Sub(b.at)) * 100)
				}
			}
		}
		out = append(out, r)
	}
	d.before = now
	slices.SortFunc(out, func(a, b Container) int { return strings.Compare(a.Name, b.Name) })
	return out
}

// fromCgroup reads the figures where the kernel keeps them, under the names the two cgroup
// drivers of Docker give. False elsewhere: cgroup v1, rootless, or this agent in a container.
func (r *Container) fromCgroup(id string, memTotal uint64) (dockerUse, bool) {
	for _, dir := range []string{cgroupRoot + "/system.slice/docker-" + id + ".scope/", cgroupRoot + "/docker/" + id + "/"} {
		us, ok := field(readFile(dir+"cpu.stat"), "usage_usec")
		used, ok2 := readNumber(dir + "memory.current")
		if !ok || !ok2 {
			continue
		}
		// The page cache is not memory the container needs: `docker stats` leaves it out too.
		cache, _ := field(readFile(dir+"memory.stat"), "inactive_file")
		r.MemUsed, r.MemLimit = sub(used, cache), memTotal
		if limit, ok := readNumber(dir + "memory.max"); ok { // else `max`
			r.MemLimit = limit
		}
		return dockerUse{us * 1000, time.Now()}, true
	}
	return dockerUse{}, false
}

type dockerStats struct {
	CPU struct {
		Usage struct {
			Total uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
	} `json:"cpu_stats"`
	Memory struct {
		Usage, Limit uint64
		Stats        struct {
			Inactive uint64 `json:"inactive_file"`
			Cache    uint64 `json:"cache"`
		}
	} `json:"memory_stats"`
}

func (r *Container) fromAPI(id string) (dockerUse, bool) {
	var s dockerStats
	if !dockerGet("/containers/"+id+"/stats?stream=false&one-shot=true", &s) {
		return dockerUse{}, false
	}
	m := s.Memory
	r.MemUsed, r.MemLimit = sub(m.Usage, max(m.Stats.Inactive, m.Stats.Cache)), m.Limit
	return dockerUse{s.CPU.Usage.Total, time.Now()}, true
}

// digestOf: one image can come from several repositories, the digest is the one of its own.
func digestOf(image string, digests []string) string {
	repo := image
	if i := strings.LastIndex(image, ":"); i >= 0 && !strings.Contains(image[i:], "/") {
		repo = image[:i]
	}
	for _, d := range digests {
		if r, digest, ok := strings.Cut(d, "@"); ok && r == repo {
			return digest
		}
	}
	return ""
}

// unframe: logs of a container without a terminal come as frames, stream, 3 zero bytes, length,
// text.
func unframe(raw []byte) string {
	var out []byte
	i := 0
	for i+8 <= len(raw) && raw[i] <= 2 && raw[i+1]|raw[i+2]|raw[i+3] == 0 {
		end := min(i+8+int(binary.BigEndian.Uint32(raw[i+4:])), len(raw))
		out = append(out, raw[i+8:end]...)
		i = end
	}
	if i == 0 {
		out = raw
	}
	return strings.ToValidUTF8(string(out), "\ufffd")
}

// runContainer starts, stops or restarts a container, or reads its last lines.
func runContainer(op, name string) (string, error) {
	if !containerName.MatchString(name) {
		return "", errText("invalid container name")
	}
	method, path := "POST", "/containers/"+name+"/"+op
	switch op {
	case "start", "stop", "restart":
	case "logs":
		method, path = "GET", path+"?stdout=1&stderr=1&tail=200&timestamps=1"
	default:
		return "", errText("unknown operation")
	}
	status, body, err := dockerCall(method, path)
	switch {
	case err != nil:
		return "", wrap(err, "Docker is not reachable")
	case status == 200 && op == "logs":
		return unframe(body), nil
	case status == 204:
		return op + " done", nil
	case status == 304:
		return "nothing to do: already " + map[string]string{"start": "started"}[op] + map[string]string{"stop": "stopped"}[op], nil
	case status == 404:
		return "", errText("no such container")
	}
	return "", fmt.Errorf("Docker answered %d: %s", status, strings.TrimSpace(string(body)))
}
