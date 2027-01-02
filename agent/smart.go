package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"
)

// Disk health from `smartctl -j`, reduced to ok, warn or crit plus remaining life.

const (
	lifeCrit = 10
	lifeWarn = 20
)

// ATA attributes whose normalised value is "percent of life left".
var wearAttrs = []int{231, 233, 177, 202}

type smartData struct {
	Model    string  `json:"model_name"`
	Serial   string  `json:"serial_number"`
	Rotation *uint64 `json:"rotation_rate"`
	Block    uint64  `json:"logical_block_size"`
	Cycles   *uint64 `json:"power_cycle_count"`
	Capacity struct {
		Bytes *uint64 `json:"bytes"`
	} `json:"user_capacity"`
	Status *struct {
		Passed *bool `json:"passed"`
	} `json:"smart_status"`
	Temp struct {
		Current *int32 `json:"current"`
	} `json:"temperature"`
	PowerOn struct {
		Hours *uint64 `json:"hours"`
	} `json:"power_on_time"`
	Nvme *struct {
		Used    *uint64 `json:"percentage_used"`
		Warning uint64  `json:"critical_warning"`
		Written *uint64 `json:"data_units_written"`
	} `json:"nvme_smart_health_information_log"`
	Ata struct {
		Table []struct {
			ID    int    `json:"id"`
			Value uint64 `json:"value"`
			Raw   struct {
				Value uint64 `json:"value"`
			} `json:"raw"`
		} `json:"table"`
	} `json:"ata_smart_attributes"`
}

// decode reads what it can: a field of an unexpected type is left empty, as each drive has its
// own ways. False for what is no JSON.
func decode(text string, into any) bool {
	var odd *json.UnmarshalTypeError
	err := json.Unmarshal([]byte(text), into)
	return err == nil || errors.As(err, &odd)
}

// scanSmart gives nil when nothing can be read, so the monitor keeps showing the last state.
func scanSmart() []SmartDisk {
	flash := emmc("/sys")
	if !installed("smartctl") {
		return flash
	}
	var found struct {
		Devices []struct {
			Name string `json:"name"`
		} `json:"devices"`
	}
	// The exit code tells of the disk's health, not of the program's.
	if text, _ := output(nil, "smartctl", "--scan-open", "-j"); !decode(text, &found) {
		return nil
	}
	out := []SmartDisk{}
	for _, d := range found.Devices {
		// `-n standby` skips sleeping disks instead of spinning them up.
		text, _ := output(nil, "smartctl", "-j", "-a", "-n", "standby", d.Name)
		var s smartData
		if decode(text, &s) && s.Status != nil {
			out = append(out, parseSmart(d.Name, s))
		}
	}
	return append(out, flash...)
}

// emmc is the wear of soldered flash, as in a Raspberry Pi CM or a mini PC, which smartctl does not
// know: the kernel gives it in sysfs. From Beszel's agent (agent/emmc_linux.go, MIT, see
// THIRD-PARTY.md). An SD card tells none of it.
func emmc(sys string) (out []SmartDisk) {
	dirs, _ := filepath.Glob(sys + "/class/block/mmcblk*")
	for _, dir := range dirs {
		name := filepath.Base(dir)
		if !wholeDisk.MatchString(name) { // partitions, and the boot areas of the chip
			continue
		}
		file := func(n string) string { return readFile(dir + "/device/" + n) }
		// Newer kernels put both estimates in one file.
		lives := strings.Fields(file("life_time"))
		if len(lives) == 0 {
			lives = []string{file("device_life_time_est_typ_a"), file("device_life_time_est_typ_b")}
		}
		used := uint64(0)
		for _, l := range lives {
			n, _ := strconv.ParseUint(l, 0, 8)
			used = max(used, n)
		}
		end, _ := strconv.ParseUint(file("pre_eol_info"), 0, 8)
		if used == 0 && end == 0 {
			continue
		}
		d := SmartDisk{Device: "/dev/" + name, Model: file("name"), Serial: file("serial"), Kind: "eMMC"}
		if sectors, ok := readNumber(dir + "/size"); ok {
			d.Capacity = ptr(sectors * 512)
		}
		life := 101
		if used > 0 { // JEDEC: 1 is up to 10 % used, 10 up to 100 %, 11 beyond
			life = int(sub(100, (used-1)*10))
			d.LifeLeftPct = ptr(uint8(life))
		}
		switch {
		case end == 3:
			d.Health, d.Reason = Crit, "its spare blocks are used up"
		case life <= lifeCrit:
			d.Health, d.Reason = Crit, fmt.Sprintf("%d%% life left", life)
		case end == 2:
			d.Health, d.Reason = Warn, "most of its spare blocks are used"
		case life <= lifeWarn:
			d.Health, d.Reason = Warn, fmt.Sprintf("%d%% life left", life)
		}
		out = append(out, d)
	}
	return out
}

func parseSmart(device string, s smartData) SmartDisk {
	d := SmartDisk{Device: device, Model: s.Model, Serial: s.Serial, TempC: s.Temp.Current, PowerOnHours: s.PowerOn.Hours, Capacity: s.Capacity.Bytes, PowerCycles: s.Cycles}
	if d.Model == "" {
		d.Model = "unknown"
	}
	block := s.Block
	if block == 0 {
		block = 512
	}
	raw := map[int]uint64{}
	value := map[int]uint64{}
	for _, a := range s.Ata.Table {
		raw[a.ID], value[a.ID] = a.Raw.Value, a.Value
	}
	var warning uint64
	switch {
	case s.Nvme != nil:
		d.Kind, warning = "NVMe", s.Nvme.Warning
		if s.Nvme.Used != nil {
			d.LifeLeftPct = ptr(uint8(sub(100, *s.Nvme.Used)))
		}
		if s.Nvme.Written != nil {
			// A data unit is 1000 sectors of 512 bytes, whatever the drive's block size.
			d.WrittenBytes = ptr(times(*s.Nvme.Written, 512_000))
		}
	case s.Rotation != nil && *s.Rotation > 0:
		d.Kind = "HDD"
	case s.Rotation != nil:
		d.Kind = "SSD"
	}
	if d.LifeLeftPct == nil {
		for _, id := range wearAttrs {
			if v, ok := value[id]; ok {
				d.LifeLeftPct = ptr(uint8(min(v, 100)))
				break
			}
		}
	}
	if lbas, ok := raw[241]; ok && d.WrittenBytes == nil {
		d.WrittenBytes = ptr(times(lbas, block))
	}
	d.BadSectors = raw[5] + raw[197] + raw[198]

	life := 101
	if d.LifeLeftPct != nil {
		life = int(*d.LifeLeftPct)
	}
	switch {
	case s.Status != nil && s.Status.Passed != nil && !*s.Status.Passed:
		d.Health, d.Reason = Crit, "SMART self-assessment failed"
	case warning != 0:
		d.Health, d.Reason = Crit, fmt.Sprintf("NVMe critical warning %d", warning)
	case life <= lifeCrit:
		d.Health, d.Reason = Crit, fmt.Sprintf("%d%% life left", life)
	case d.BadSectors > 0:
		d.Health, d.Reason = Warn, fmt.Sprintf("%d bad sectors", d.BadSectors)
	case life <= lifeWarn:
		d.Health, d.Reason = Warn, fmt.Sprintf("%d%% life left", life)
	}
	return d
}

// times multiplies counters a drive may make up, without going round.
func times(a, b uint64) uint64 {
	if b != 0 && a > math.MaxInt64/b {
		return 0
	}
	return a * b
}
