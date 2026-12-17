# Issue 304: how memory pressure is read on the Mac

Target: Apple silicon Mac (arm64, 16 GiB), macOS (Darwin 27.2.0).

## What was run

In this host's own shell, with the sandbox switched off:

```
$ sysctl -n kern.memorystatus_vm_pressure_level
sysctl: sysctl fmt -1 1024 1: Operation not permitted
$ python3 -I -c '... sysctlbyname("kern.memorystatus_vm_pressure_level") ...'
-1            (EPERM)
$ memory_pressure -Q
kern.memorystatus_vm_pressure_level: Operation not permitted
$ sysctl -a | grep -iE "press|memorystatus"
(prints nothing)
```

Every sysctl route to the numeric level (`1` normal, `2` warning, `4` critical)
is refused in toddler's host, so the sysctl cannot be relied on here.

## What toddler reads

`readMacPressure` in `src/memory-gate.ts` tries that sysctl first, then falls back
to `memory_pressure`, which runs without privileges:

```
$ memory_pressure
The system has 17179869184 (1048576 pages with a page size of 16384).
...
System-wide memory free percentage: 78%
```

That percentage is the kernel's own figure, which counts reclaimable memory
(unlike `vm_stat` free pages, which are not used). At or below 10% is critical,
at or below 20% warning, else normal. These thresholds were chosen here, not
taken from Apple. Only if both commands fail does the gate let sessions start,
printing "cannot read memory pressure (...)" once on stderr.

Tested with fakes: sysctl refused plus a 5% reading gives critical.

## Linux

Not read on a real host here. The reader uses `MemAvailable` in `/proc/meminfo`,
capped by the cgroup limit minus usage (`memory.max` / `memory.current`, or the
v1 `memory.limit_in_bytes` / `memory.usage_in_bytes`), with a 1 GiB floor. Tested
with fakes; real-host confirmation is left to issues 320 and 329.
