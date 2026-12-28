# G1 Nav Playground

A learned whole-body planner walks a simulated Unitree G1 through obstacles. In these runs the robot ducks under a bar, draws
its arms in and turns sideways through a gap.

**[Open the playground](https://linjiw.github.io/g1-nav-playground/)**: pick one of eight courses, or click a yellow ring, and
watch the run in 3D with every plan. The 12 runs are selected runs that reach the goal. They were recorded in simulation, and
the page replays them step by step.

Made by [Linji (Joey) Wang](https://linjiw.github.io/), robotics Ph.D. student at George Mason University:
[research](https://linjiw.github.io/research/), [resume](https://linjiw.github.io/cv/), [joewwang@outlook.com](mailto:joewwang@outlook.com).

This repository holds the page and its recorded runs. The planner and its model weights are not in it, and the page asks no
server but its own.

## Credits

- Unitree G1 model © Unitree Robotics (BSD-3-Clause, `licenses/unitree-BSD-3-Clause.txt`; meshes simplified).
- The whole-body controller in the recordings is SONIC, © NVIDIA (NVIDIA Open Model License). It is not part of this page.
- three.js (MIT, `vendor/three/LICENSE`), icons from Lucide (ISC, `licenses/Lucide-ISC.txt`), typefaces
  Fraunces, Roboto and Fira Code (SIL Open Font License, `licenses/*-OFL.txt`).

It is a simulation; nothing here drives a real robot.

## Development checks

The page has no build step. Node 22 or newer and the packages are needed for the tests only.

```sh
npm ci
npm test
python3 -m http.server 8672 --bind 127.0.0.1
```

With that server running, in another terminal:

```sh
CHROME=/path/to/chrome npm run test:browser
```

`CHROME` defaults to `/opt/google/chrome/chrome`, and `SITE` replaces the default address `http://127.0.0.1:8672`. The browser
test steps through every plan of all 12 runs. It also checks slow and failed downloads, every control by keyboard, and what
happens at the end of a run. A phone must have targets of 44 px and a free view of the robot, and a browser without WebGL or
JavaScript must get its message. Results and pictures go to `test-results/`, which git ignores.

`node tools/og.mjs` draws the picture of a shared link, `og.png`, from the page itself.

All 12 runs reach the goal, which means that the robot comes within 0.4 m of it, without touching an obstacle. In the full
course it then comes to rest 0.429 m from the goal, just outside that radius.
