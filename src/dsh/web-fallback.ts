import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

function snakeHtml() {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#081413">
    <title>霓虹贪吃蛇</title>
    <link rel="stylesheet" href="styles.css">
  </head>
  <body>
    <main class="game-shell">
      <header class="hero">
        <div>
          <p class="eyebrow">ARCADE / 01</p>
          <h1>霓虹贪吃蛇</h1>
          <p class="subtitle">吃到光点，别撞墙，也别咬到自己。</p>
        </div>
        <div class="scoreboard" aria-live="polite">
          <div><span>当前得分</span><strong id="score">0</strong></div>
          <div><span>最高分</span><strong id="high-score">0</strong></div>
        </div>
      </header>

      <section class="game-card">
        <div class="toolbar">
          <button id="start" class="primary" type="button">开始游戏</button>
          <button id="restart" type="button">重新开始</button>
          <span id="status" role="status">方向键 / WASD 控制</span>
        </div>
        <div class="canvas-wrap">
          <canvas id="game" width="640" height="640" aria-label="贪吃蛇游戏画布"></canvas>
          <div id="overlay" class="overlay">
            <p>准备进入霓虹网格</p>
            <button id="overlay-start" class="primary" type="button">开始游戏</button>
          </div>
        </div>
        <div class="mobile-controls" aria-label="触屏方向控制">
          <button type="button" data-direction="up" aria-label="向上">↑</button>
          <button type="button" data-direction="left" aria-label="向左">←</button>
          <button type="button" data-direction="down" aria-label="向下">↓</button>
          <button type="button" data-direction="right" aria-label="向右">→</button>
        </div>
      </section>
      <footer>使用方向键或 WASD · 空格暂停 · 最高分保存在当前项目</footer>
    </main>
    <script src="app.js"></script>
  </body>
</html>`;
}

const snakeCss = `:root {
  color-scheme: dark;
  font-family: "Segoe UI", "Microsoft YaHei", sans-serif;
  background: #081413;
  color: #effff8;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(circle at 15% 10%, #214b414d, transparent 34rem),
    radial-gradient(circle at 90% 80%, #3b2d654d, transparent 30rem),
    #081413;
}
button {
  border: 1px solid #356058;
  border-radius: 10px;
  background: #102823;
  color: #e8fff7;
  padding: 10px 15px;
  font: inherit;
  cursor: pointer;
}
button:hover { border-color: #64e8c3; }
button:focus-visible { outline: 2px solid #7ef5d0; outline-offset: 3px; }
.primary {
  border-color: #32b28f;
  background: linear-gradient(135deg, #24b98e, #4ed7ac);
  color: #031711;
  font-weight: 700;
}
.game-shell {
  width: min(100%, 920px);
  margin: 0 auto;
  padding: 32px 20px 24px;
}
.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 22px;
}
.eyebrow {
  margin: 0 0 8px;
  color: #5ce8bd;
  font-size: 10px;
  letter-spacing: .24em;
}
h1 {
  margin: 0;
  font-size: clamp(34px, 7vw, 58px);
  line-height: 1;
  letter-spacing: -.055em;
}
.subtitle { margin: 13px 0 0; color: #9bbdb4; }
.scoreboard { display: flex; gap: 10px; }
.scoreboard div {
  min-width: 104px;
  padding: 12px 14px;
  border: 1px solid #24453f;
  border-radius: 12px;
  background: #0b1d1a;
}
.scoreboard span { display: block; color: #79a69a; font-size: 10px; }
.scoreboard strong { display: block; margin-top: 4px; color: #72f4c8; font-size: 22px; }
.game-card {
  border: 1px solid #24453f;
  border-radius: 20px;
  background: #0a1917cc;
  padding: 14px;
  box-shadow: 0 24px 80px #0007;
}
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  padding: 0 2px 12px;
}
#status { margin-left: auto; color: #7fa89d; font-size: 11px; }
.canvas-wrap {
  position: relative;
  width: min(100%, 680px);
  aspect-ratio: 1;
  margin: 0 auto;
  border-radius: 14px;
  overflow: hidden;
  background: #07110f;
}
canvas { display: block; width: 100%; height: 100%; }
.overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 14px;
  text-align: center;
  background: #05100de6;
  backdrop-filter: blur(4px);
}
.overlay[hidden] { display: none; }
.overlay p { margin: 0; color: #b6d7cf; }
.mobile-controls {
  display: grid;
  grid-template-columns: repeat(3, 48px);
  justify-content: center;
  gap: 6px;
  margin-top: 14px;
}
.mobile-controls button { width: 48px; height: 40px; padding: 0; }
.mobile-controls [data-direction="up"] { grid-column: 2; }
.mobile-controls [data-direction="left"] { grid-column: 1; }
.mobile-controls [data-direction="down"] { grid-column: 2; }
.mobile-controls [data-direction="right"] { grid-column: 3; }
footer { padding: 16px 3px 0; color: #668c82; text-align: center; font-size: 11px; }
@media (max-width: 640px) {
  .game-shell { padding: 20px 12px; }
  .hero { align-items: stretch; flex-direction: column; }
  .scoreboard div { min-width: 0; flex: 1; }
  #status { width: 100%; margin-left: 0; }
}
`;

const snakeJs = `(() => {
  "use strict";
  const canvas = document.querySelector("#game");
  const context = canvas.getContext("2d");
  const scoreNode = document.querySelector("#score");
  const highScoreNode = document.querySelector("#high-score");
  const statusNode = document.querySelector("#status");
  const startButton = document.querySelector("#start");
  const restartButton = document.querySelector("#restart");
  const overlay = document.querySelector("#overlay");
  const overlayStart = document.querySelector("#overlay-start");
  const grid = 20;
  const cel = 32;
  const directions = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };
  let snake = [];
  let direction = directions.right;
  let nextDirection = directions.right;
  let food = { x: 14, y: 10 };
  let score = 0;
  let highScore = 0;
  let state = "ready";
  let ticker = null;

  function setStatus(value) {
    statusNode.textContent = value;
  }

  function reset() {
    snake = [
      { x: 7, y: 10 },
      { x: 6, y: 10 },
      { x: 5, y: 10 },
    ];
    direction = directions.right;
    nextDirection = directions.right;
    score = 0;
    scoreNode.textContent = "0";
    placeFood();
    draw();
  }

  function placeFood() {
    do {
      food = {
        x: Math.floor(Math.random() * grid),
        y: Math.floor(Math.random() * grid),
      };
    } while (snake.some((part) => part.x === food.x && part.y === food.y));
  }

  function roundedRect(x, y, size, radius) {
    context.beginPath();
    context.roundRect(x, y, size, size, radius);
    context.fill();
  }

  function draw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#071614";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = "#123a32";
    context.lineWidth = 1;
    for (let i = 1; i < grid; i++) {
      context.beginPath();
      context.moveTo(i * cel, 0);
      context.lineTo(i * cel, canvas.height);
      context.stroke();
      context.beginPath();
      context.moveTo(0, i * cel);
      context.lineTo(canvas.width, i * cel);
      context.stroke();
    }
    const glow = context.createRadialGradient(
      (food.x + .5) * cel, (food.y + .5) * cel, 2,
      (food.x + .5) * cel, (food.y + .5) * cel, cel * .72,
    );
    glow.addColorStop(0, "#fff5bb");
    glow.addColorStop(.35, "#ffdd68");
    glow.addColorStop(1, "#ff8e4f00");
    context.fillStyle = glow;
    context.beginPath();
    context.arc((food.x + .5) * cel, (food.y + .5) * cel, cel * .7, 0, Math.PI * 2);
    context.fill();
    snake.forEach((part, index) => {
      context.fillStyle = index === 0 ? "#8bffda" : index % 2 ? "#37d3a6" : "#24b78f";
      roundedRect(part.x * cel + 3, part.y * cel + 3, cel - 6, index === 0 ? 9 : 7);
    });
    if (snake.length) {
      const head = snake[0];
      context.fillStyle = "#071614";
      context.beginPath();
      context.arc(head.x * cel + 11, head.y * cel + 13, 2.2, 0, Math.PI * 2);
      context.arc(head.x * cel + 21, head.y * cel + 13, 2.2, 0, Math.PI * 2);
      context.fill();
    }
  }

  function setDirection(name) {
    const candidate = directions[name];
    if (!candidate) return;
    if (candidate.x + direction.x === 0 && candidate.y + direction.y === 0) return;
    nextDirection = candidate;
  }

  function step() {
    if (state !== "running") return;
    direction = nextDirection;
    const head = {
      x: snake[0].x + direction.x,
      y: snake[0].y + direction.y,
    };
    const hitsWall = head.x < 0 || head.y < 0 || head.x >= grid || head.y >= grid;
    const hitsSelf = snake.some((part) => part.x === head.x && part.y === head.y);
    if (hitsWall || hitsSelf) {
      state = "over";
      setStatus("游戏结束 · 点击重新开始");
      startButton.textContent = "开始游戏";
      overlay.hidden = false;
      overlay.querySelector("p").textContent = "撞到了。再来一局？";
      overlayStart.textContent = "重新开始";
      if (ticker) clearInterval(ticker);
      ticker = null;
      draw();
      return;
    }
    snake.unshift(head);
    if (head.x === food.x && head.y === food.y) {
      score += 10;
      scoreNode.textContent = String(score);
      if (score > highScore) {
        highScore = score;
        highScoreNode.textContent = String(highScore);
        if (window.projectData) {
          window.projectData.set("snake:high-score", highScore).catch(() => {
            overlay.querySelector("p").textContent = "最高分保存失败，游戏仍可继续";
          });
        }
      }
      placeFood();
    } else {
      snake.pop();
    }
    draw();
  }

  function start() {
    if (state === "running") {
      state = "paused";
      setStatus("已暂停 · 空格继续");
      startButton.textContent = "继续";
      return;
    }
    if (state === "over") reset();
    state = "running";
    overlay.hidden = true;
    startButton.textContent = "暂停";
    setStatus("进行中");
    if (!ticker) ticker = setInterval(step, 115);
  }

  function restart() {
    if (ticker) clearInterval(ticker);
    ticker = null;
    state = "ready";
    reset();
    overlay.hidden = false;
    overlay.querySelector("p").textContent = "准备进入霓虹网格";
    overlayStart.textContent = "开始游戏";
    setStatus("方向键 / WASD 控制");
    startButton.textContent = "开始游戏";
  }

  document.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    const map = {
      arrowup: "up", w: "up",
      arrowdown: "down", s: "down",
      arrowleft: "left", a: "left",
      arrowright: "right", d: "right",
    };
    if (map[key]) {
      event.preventDefault();
      setDirection(map[key]);
    } else if (event.code === "Space") {
      event.preventDefault();
      start();
    }
  });
  startButton.addEventListener("click", start);
  restartButton.addEventListener("click", restart);
  overlayStart.addEventListener("click", () => {
    if (state === "over") restart();
    start();
  });
  document.querySelectorAll("[data-direction]").forEach((button) => {
    button.addEventListener("click", () => setDirection(button.dataset.direction));
  });

  if (window.projectData) {
    window.projectData.get("snake:high-score")
      .then((value) => {
        highScore = Number.isFinite(Number(value)) ? Number(value) : 0;
        highScoreNode.textContent = String(highScore);
      })
      .catch(() => {
        setStatus("最高分读取失败 · 仍可游戏");
      });
  }
  reset();
})();`;

export async function buildFallbackWeb(directory: string, prompt: string) {
  if (!/(?:贪吃蛇|snake)/i.test(prompt))
    return { created: false as const, kind: "unsupported" };
  const project = path.join(directory, "project");
  await mkdir(project, { recursive: true });
  await Promise.all([
    writeFile(path.join(project, "index.html"), snakeHtml(), "utf8"),
    writeFile(path.join(project, "styles.css"), snakeCss, "utf8"),
    writeFile(path.join(project, "app.js"), snakeJs, "utf8"),
  ]);
  return {
    created: true as const,
    kind: "snake" as const,
    files: ["index.html", "styles.css", "app.js"],
  };
}
