# AppArmor for container acceptance

The [container acceptance workflow](../../.github/workflows/docker.yml) runs the
`compose` job on an ephemeral GitHub-hosted Linux runner. It selects the base
Compose file and [CI overlay](compose.apparmor.yaml) for one isolated project.
The overlay requires `AGENTHUB_CI_APPARMOR=1`, a valid run ID and attempt, and
the default Docker context at `unix:///var/run/docker.sock`. Production deployments
use the base file alone.

## Profile scope

The CI profile extends the [Moby default](https://github.com/moby/profiles/blob/f862455628f78f84c937e967e4a03902fb1dee11/apparmor/template.go)
under [Apache-2.0](../MOBY-PROFILES-LICENSE). Its additional mount and pivot
permissions apply to **every process in the container**. They cover the operations
in Bubblewrap’s [setup](https://github.com/containers/bubblewrap/blob/v0.8.0/bubblewrap.c#L2842)
and [bind mounts](https://github.com/containers/bubblewrap/blob/v0.8.0/bind-mount.c#L355).

- root rslave propagation only at `/`, and rprivate only at `/oldroot/`;
- new tmpfs at `/tmp/` or `/newroot/**`; new proc/devpts only below `/newroot/`;
- exact recursive binds `/tmp/newroot/` to itself, `/oldroot/proc/` to `/proc/` and `/oldroot/` to `/newroot/`, plus exact bind/rbind option sets, with explicit silent variants, only below `/tmp/newroot/` or `/newroot/`;
- remount of existing mounts only at `/newroot/` or below it;
- the two specific Bubblewrap pivots: `/tmp/` with old root `/tmp/oldroot/`, then `/newroot/` with the same old-root path.

After the first pivot, [Bubblewrap 0.12.0](https://github.com/containers/bubblewrap/blob/v0.12.0/bubblewrap.c#L3060-L3071)
binds the existing proc tree into its temporary root to resolve `/proc/self/fd`
during setup. The CI comparison reports a denial here as `bootstrap_proc_bind_failed`.
The later `--proc` operation still creates procfs only under `/newroot/`.

## Verification and cleanup

[apparmor_control.py](apparmor_control.py) validates the policy and adds it under
a fixed name. Loading fails on a name collision. The workflow checks the default
and named profiles in the same project, verifies the active label and container
restrictions, and exercises the Worker and Chromium.

Run the contract tests from the repository root.

```sh
python3 tests/ci-apparmor.py
python3 tests/ci-host-diagnostics.py
python3 tests/container-acceptance-diagnostics.py
python3 tests/ci-compose.py
```

The job removes its project containers and volumes before the runner is discarded.
To restore a retained container to the default policy, recreate it with the original
settings, preserve its volume and verify its active label. Restarting alone keeps
the previous policy.
