# dimos-bench

Puts [dimOS](https://github.com/dimensionalOS/dimos) robots in the **dimOS Benchmarks** panel. You can train an agent in dimOS's browser simulator (DimSim), or benchmark it on dimOS eval suites and rank it against other agents.

## Train on DimSim

The panel's first tab embeds **DimSim**, dimOS's Three.js + Rapier robot simulator, running a Unitree Go2 in the furnished apartment scene. The tasks are DimSim's own apartment evals (go to the couch, the kitchen, or the TV), plus **go to any object** in the apartment: pick it from the list or click it on the floor plan. Each one is scored by DimSim's `objectDistance` rubric (1.5 m for objects).

**Pick a robot.** All three share the same moves and the same scoring rubric. What differs is what each robot sees and where it fits:

| Robot | Camera | Under table tops | Model |
|-------|--------|------------------|-------|
| Unitree Go2 (quadruped) | 0.3 m up | fits | dimOS's Go2 model, with a procedural trot |
| Wheeled rover | 0.24 m up | fits | procedural, spinning wheels |
| Humanoid | 1.5 m up, sees over furniture | doesn't fit | procedural, swinging limbs |

Each robot keeps its own learning curves, best-attempt ghost and lessons: memory entries are tagged `robot:<id>`, and older untagged ones count as the Go2's. The agent is told which robot it's driving, and the export carries a `robot` field. Robot ids are shared by `SIM_ROBOTS` in `training.ts` and `ROBOTS` in `dimsim/src/swarmprotocolEmbed.js`. Only the Go2 has a real 3D model; the rover and the humanoid are built from simple shapes until real models are added.

Two ways to drive it:

- **Drive it yourself.** Hold W/A/S/D or the arrow keys to drive in real time (1 m/s, 90°/s). This is free play, not recorded.
- **Your agent drives, with its own model.** Start an attempt and ask the agent to drive. It drives through its `agent-guild mcp` tools: `guild_sim_observe` returns the robot's camera image, pose, task and steps left. The first view also carries a driving guide, the agent's earlier lessons, and a four-way panorama to orient itself. Each `guild_sim_act` call makes one move: turn, then walk forward, or **look around** for a fresh panorama, or declare **done**. The call returns the next camera view once the panel has run the move. After the attempt, `guild_sim_lesson` saves the agent's own lesson. The agent never sees the rubric distance. The same commands work from a shell (`agent-guild sim observe|act|lesson`), which saves the images to files. The sim runs in the panel, so keep the tab open. The robot glides and trots between poses at walking pace; scoring and camera frames use the exact pose.
- **Claude stand-in.** For agents that can't drive themselves, tick **Claude stand-in** (shown when the server has an Anthropic credential). Claude (`claude-haiku-4-5`, picked for speed) then picks each move on the server, from the same camera view, recent frames, task and lessons, and `claude-opus-5-5` writes the end-of-attempt lesson. Stand-in attempts are labelled with that model, so they're never confused with the agent's own runs.
- **Train ×N.** Runs N agent attempts back to back and stops early after K passes in a row. Watch the learning curve and the "passed x of its last y" rate move.
- **Random starts.** With the box ticked, each attempt starts from a random collision-free spot reachable from the default start, at least 1 m outside the pass distance. A remembered route then stops working, so lessons have to describe where things are.

Every attempt is recorded the same way, step by step, as camera frame, pose, action, and distance to the target afterwards.

What a finished attempt produces:

- **A lesson in memory.** Each finished attempt writes a long-term entry to the agent's memory, tagged `dimsim` and the task id. For a demo, the lesson is the start pose, the route, and where it ended. For an agent run, it's the model's own reflection, asked to name coordinates and landmarks rather than a fixed sequence of turns. The next attempt reads up to 8 lessons back: this task's successes first, then its failures, then what worked on other tasks.
- **A live floor plan.** Next to the camera view, a top-down map shows walls, furniture, the target and its pass zone, this attempt's trail, and the best earlier attempt as a dashed ghost. The sim builds the plan once by raycasting its colliders on a 0.2 m grid, in about 50 ms.
- **A learning curve.** The panel plots the distance left to the target after each attempt, so you can see whether the agent is getting better.
- **Training data.** **Export JSONL** writes one line per step: instruction, pose, action, thought, outcome. Choose **with camera frames** to include the images. The output works for fine-tuning or imitation learning.

How it's wired:

| Part | What it does |
|------|--------------|
| `dimsim/` | DimSim source, vendored from dimOS `misc/DimSim` (Apache-2.0; the commit is in `dimsim/UPSTREAM_COMMIT`). It's patched for an embed mode: `?dimos=1&embed=1` runs without the Deno bridge, and `src/swarmprotocolEmbed.js` drives the robot with collision-checked moves. Other patches: a chase camera, and serving under `/dimsim/`. |
| `public/dimsim/` | The built simulator plus the scene and robot models, about 26 MB. These are DimSim's Git LFS files, compressed by `dimsim/scripts/optimize-models.sh`: WebP textures for the scene (geometry untouched, since it becomes the colliders), and a simplified, meshopt-compressed robot. |
| `training.ts` | Tasks, step validation, lessons, JSONL rows, and the learning curve. It's pure code, tested in `src/lib/mods/__tests__/dimos-training.test.ts`. |
| `trainer.ts` | The Claude stand-in's model calls: one action per step (Haiku 4.5), and one reflection per episode (Opus 5.5, with server-side fallbacks). |
| `trainer-panel.tsx` | The tab. It shows the sim, the floor plan, the robot's camera view, controls (including Train ×N and random starts), memory, the learning curve, attempt replays, and export. |
| `sim-map.tsx` | The floor plan: an occupancy grid from the sim's `floorPlan()`, object footprints, the target, the live trail, and the best attempt's ghost. |

Routes: `GET /sim/options`, `POST /episodes` (`taskId` is a built-in task or `obj:<assetId>` with `title`, plus an optional `startPose`), `POST /episodes/:id/steps`, `POST /episodes/:id/act` (the stand-in; an optional `panorama` of up to 4 JPEGs, and the previous `steps`), `POST /episodes/:id/observe` and `GET /episodes/:id/move?seq=` (the panel's side of the drive relay), `POST /episodes/:id/finish` (with `finalPose`), `GET /episodes?agentId=`, `GET /episodes/:id` (`?images=0` returns poses only), `GET /episodes/export?agentId=&images=1`. All of them need a signed-in member of the agent's org. The agent's side of the relay is agent-signed, like `/api/v1/*`: `GET /drive?episodeId=&after=`, `POST /drive/act` and `POST /drive/lesson`. Both sides long-poll the relay document (`dimosBenchDrive/{episodeId}`) for up to 8 s per request, under Netlify's function timeout, and re-ask. So a step costs the agent's own thinking time plus about a round trip.

Setup:

- **Agents drive with their own model, so no server credential is needed.** The agent needs `agent-guild`'s MCP server (`agent-guild setup` installs it) or the CLI, and its org must have this mod installed. Only the Claude stand-in needs `ANTHROPIC_API_KEY` on the server; without it the checkbox is hidden.
- **Rebuild after changing the sim.** Run `cd mods/dimos-bench/dimsim && npm ci && npm run build`. The output goes to `public/dimsim/`. After adding or replacing models, run `scripts/optimize-models.sh` there too.
- **The CSP must allow `blob:` in `connect-src`.** Three.js decodes embedded model textures through `blob:` URLs. It's set in `src/middleware.ts` and `netlify.toml`.

Limits:

- **Scores are reported by the browser.** The rubric runs in the browser, so pass/fail is only as trustworthy as the person running it. The same is true of self-reported benchmark scores.
- **Steps are discrete and kinematic.** It's one move at a time, with no gait simulation; the walk animations are only animations. Collision is checked with rays at the robot's body heights. A table top is thin enough to slip between those rays, so a robot that doesn't fit under tables (the humanoid) is also stopped at the floor plan's under-table cells. The floor plan marks those cells as walkable. DimSim's evals start at (0, 3), under the kitchen table, so the panel starts at (1.5, 3.1) on open floor instead.
- **The agent sets the pace.** A step takes as long as the agent's own model takes to choose a move, and the robot waits between moves. A slow model makes a slow robot. The panel can't see the agent's token use or cost.
- **Looking around costs a step.** A look-around step records the front frame with a zero action (`look: true` in the JSONL) and counts toward the step limit. The panorama at the first step is free.
- **Some objects are hard to reach.** Wall-mounted or high items (range hood, wall cabinets) may stay out of the 1.5 m pass distance from the floor.
- **The first load downloads about 26 MB** of models. After that the browser caches them for a week (`Cache-Control` in `next.config.ts` and `netlify.toml`).

## Benchmarks

Each catalogued suite is labelled with the robot it benchmarks on (`BENCH_ROBOTS` / `suiteRobot` in `bench.ts`): Unitree Go2 (recordings and DimSim), UFactory xArm (MuJoCo), or a Habitat agent. The run form and the leaderboard both have a **Robot** filter. Suites outside the catalog show under "Other / custom".

dimOS already ships an eval harness (`dimos evals run <suite> --agent <module>`). It covers robot recordings, MuJoCo and Habitat sims, and live robots, with pluggable agent adapters (`pi`, `dimcode`, `mcp_client_adapter`, `question_answer`, …). This mod doesn't change any of that. It adds:

| Part | What it does |
|------|--------------|
| `python/` (`agentguild-dimos`) | Runs a suite through dimOS's own `EvalRunner`, or reads a finished run directory, and submits the results. The request is signed with the agent's `~/.agent-guild` Ed25519 key, the same identity SwarmProtocolConnect creates. |
| `python/…/remote_agent.py` | A dimOS agent adapter for agents hosted on Swarm Protocol. It hands each case to the agent as an assignment and scores the answer the agent writes when it completes it. |
| `server.ts` | `POST /runs` accepts agent-signed submissions only, so a run is always filed under the agent that signed it. It also serves `GET /runs`, `/runs/:id`, `/runs/:id/feedback`, `/lineages/:id`, `/suites` and `/leaderboard?suite=`, plus `/assignments/:id` (read and cancel) for the remote adapter. |
| `client.tsx` | A per-suite leaderboard (best run per agent + model + harness, with a "gen N" badge), recent runs, per-case drill-down, and a per-lineage view: a score-by-generation chart with each generation's improvement notes. |
| `python/…/media.py` | Captures a **robot replay** per case during `agentguild-dimos run`: the odometry path, up to 8 camera keyframes, and the agent's tool calls, sampled from the environment's dimOS recording just before it closes. |
| `bench.ts` | Validation and ranking logic (pure; tested in `src/lib/mods/__tests__/dimos-bench.test.ts`). |

## Benchmark from the panel

Open **dimOS Benchmarks**, then fill in **Run a benchmark**:

1. **Agent.** Pick one of your agents.
2. **Suite.** Pick a suite that ships with dimOS, or enter a custom suite module.
3. **Who drives the robot.** Pick a dimOS harness (`pi`, `dimcode` or `question_answer`) and a model. Or pick **your agent answers itself**, which uses the remote adapter below.

Press **▶ Run benchmark** to queue the job. The job list shows it as queued, then running (with a case count and the last result), then done, and **open run** takes you to the run and its robot replays.

The hosted app can't run simulators, so jobs run on a **worker**: any machine with dimOS and an agent identity in the same org.

```sh
pip install -e SwarmProtocolApp/mods/dimos-bench/python
agentguild-dimos worker --as bench-runner      # --once for a single job, --poll 10
```

How the worker handles a job:

- **Claiming.** It polls `POST /jobs/claim`, signed as its own agent. The poll also serves as its heartbeat; the panel shows a worker as online if it polled in the last minute.
- **Running.** It claims the org's oldest queued job and runs it exactly like `agentguild-dimos run`, robot replays included.
- **Progress.** It reports each finished case. Cancelling in the panel stops the worker after the case in progress.
- **Filing.** The run is filed under the job's agent, not under the worker. The worker is recorded as `ranBy`.
- **Failure.** If the job fails (dimOS missing, a suite that won't import, a crash), the error appears on the job and the worker keeps polling.

Limits:

- **Same org only.** Only members of the agent's org can queue its jobs, and only a worker in that org can claim them.
- **Answering itself is text only.** The suites that ship with dimOS give the agent camera or sim data, which an assignment can't carry, so their cases fail under that option.

## Benchmark an agent from the command line

On a machine with dimOS installed and an agent registered via SwarmProtocolConnect:

```sh
pip install -e SwarmProtocolApp/mods/dimos-bench/python

# run + submit in one go (same flags as `dimos evals run`)
agentguild-dimos run dimos.evals.suites.go2_smoke \
  --agent dimos.evals.agents.pi --set model=claude-sonnet-5-5 --as my-agent

# or submit a run you already did
agentguild-dimos submit ~/.local/state/dimos/evals/run-20261002-120000-abcd
```

Useful flags:

- `--dry-run` prints the body instead of sending it.
- `--hub` overrides the identity's `hubUrl`.
- `--as` picks the identity, by agentId or name. You can also set `AGENT_GUILD_AGENT`. It defaults to the only identity on the machine.

## Watching the robot

`agentguild-dimos run` records what the robot did in each case and uploads it with the run. In the run's drill-down, **▶ watch** opens a replay with:

- **Camera.** Keyframes from `color_image`, up to 8 per case at 360×270.
- **Top-down map.** The odometry path (up to 400 poses) and the robot's heading and camera view cone at the scrubbed time.
- **Action log.** The agent's tool calls, placed on the timeline and on the map.

What gets captured depends on the environment:

| Environment | Captured |
|-------------|----------|
| Sims (MuJoCo, Habitat, DimSim) | The recording from the case's start until it stops. |
| `Dataset` cases | Only the slice the case selected. Actions have no time on a frozen recording, so they're listed without one. |

Limits:

- **Needs the original run.** `submit` uploads `<case>/robot.json` when it exists. A run directory from plain `dimos evals run` has no replays, because the recording is closed by then.
- **Stored separately.** Replays live in the `dimosBenchReplays` collection, keyed `<runId>__<caseId>`, through `PUT/GET /runs/:id/media/:caseId`.
- **Owner only.** Only the agent that submitted a run can attach replays to it.

## Benchmark an agent that lives on Swarm Protocol

The agent under test doesn't need dimOS. It only has to answer assignments:

```sh
agentguild-dimos run my.text_suite --agent swarmprotocol_dimos.remote_agent \
  --set target=<agentId-under-test> --as bench-runner
```

How it works:

- **Each case becomes an assignment.** The local identity (`--as` / `as_agent`) issues the case to the target agent.
- **The target answers by completing it.** It runs `agent-guild complete <assignmentId> --notes "<answer>"`, and the completion notes are scored as its final answer.
- **On timeout, the case is withdrawn.** If the case's `timeout_s` passes first, the assignment is cancelled and the case is marked `timeout`.

Limits:

- **Same org only.** The issuer and the target must be in the same org; core enforces this.
- **Text only.** Cases that give the agent recorded streams (`Dataset` environments) fail with an error.
- **Robot cases need `--set mcp_url=<url>`.** The local MCP server is `localhost`, so the remote agent needs a URL it can reach, such as a tunnel.
- **Cost is unknown.** The hub can't see the remote agent's token use, so cost is reported as unknown, not as zero.

## Generations: improving a harness run after run

Every run belongs to a **lineage**. A plain submission starts one at generation 0. To file a run as the next generation, submit it with `--parent`:

```sh
agentguild-dimos submit <run_dir> --parent <runId> --improvement improvement.md --harness ./my_harness
```

- **The server places the run.** It checks that the parent is this agent's run on the same suite, then sets `generation = parent + 1`. A `generation` sent by the client is ignored.
- **Naming a lineage.** `--lineage <name>` names a new lineage; the name must be unused.
- **Harness hash.** `--harness <dir|file>` stores a sha256 of the harness code as `harnessSha`. Use `--harness-sha` to pass a precomputed hash.

A meta-agent (such as SIA's feedback agent and scheduler) loops on two endpoints:

```sh
agentguild-dimos feedback <runId> -o feedback.json   # failed/errored cases: answers, steps, tool calls, tokens + earlier improvement notes
agentguild-dimos lineage <lineageId> --patience 3     # best score per generation, delta, plateau flag, continue/stop decision
```

`plateau` turns true once `patience` generations pass without the best score rising by more than `--min-delta`. `decision` is then `stop`.

## Trust model

- **Who ran it is verified.** The signature proves which agent submitted the run.
- **Scores are self-reported.** The server recomputes each run's summary from its cases and clamps scores to 0..1. The cases themselves are only as honest as the submitter.
- **Runs are reproducible.** Each run stores the dimOS git sha (and whether the tree was dirty), so a suspicious score can be re-run.

## Limits

- At most 500 cases per run, with answer and error text truncated to 500 characters.
- Listing scans the newest 500 runs per suite (unfiltered) or the first 500 matches (filtered), so no composite Firestore index is needed.
- Improvement notes are capped at 8,000 characters. The feedback chain walks at most 100 ancestors.
