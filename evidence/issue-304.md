# Issue 304: how memory pressure is read on the Mac

Target: Apple silicon Mac (arm64, 16 GiB), macOS (Darwin 27.2.0).

## The reading toddler uses

```
sysctl -n kern.memorystatus_vm_pressure_level
```

macOS documents this level as `1` normal, `2` warning, `4` critical.
`src/memory-gate.ts` holds new sessions at `2` and `4`. An unreadable level
holds nothing back.

## Observed here

The agent's seatbelt sandbox refuses the sysctl, so the level itself could not be
printed in the stage that wrote this:

```
$ sysctl -n kern.memorystatus_vm_pressure_level
sysctl: sysctl fmt -1 1024 1: Operation not permitted
```

The same refusal came with the sandbox switched off. So the numeric output above
is NOT confirmed on the Mac by this run. To close it, run the command above in a
normal Terminal and paste the line here (expected `1` on an idle Mac).

`memory_pressure`, which does run in the sandbox, reports on the same machine
(trimmed):

```
The system has 17179869184 (1048576 pages with a page size of 16384).
Pages free: 209233
Swapins: 0
Swapouts: 0
System-wide memory free percentage: 74%
```

It prints a free percentage, not a level, so it is not used: free figures
undercount memory macOS can reclaim.

## By-hand check (needs a person)

Neither the sandbox nor the agent's shell can read the level. Run this in a
normal Terminal on the target Mac and paste the output here:

```
sysctl -n kern.memorystatus_vm_pressure_level   # expect 1 on an idle Mac
```

If toddler's own run is refused too, it now prints "cannot read memory pressure
(...)" once on stderr, so a gate that never holds is visible instead of silent.

## Linux

Not read on a real host here. The reader uses `MemAvailable` in `/proc/meminfo`,
capped by the cgroup limit minus usage (`memory.max` / `memory.current`, or the
v1 `memory.limit_in_bytes` / `memory.usage_in_bytes`), with a 1 GiB floor. Tested
with fakes; real-host confirmation is left to issues 320 and 329.
