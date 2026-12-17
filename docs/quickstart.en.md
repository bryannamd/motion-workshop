# Motion Workshop

[한국어](../README.md) · [MCP tools](../mcp/server.js) · [License](../LICENSE)

Animate a character from one PNG. Place the pivot at the shoulder to wave an arm, move a tail behind the body, or blink both eyes together.

<img src="tori.webp" width="224" alt="Tori, a green dinosaur, waves and blinks in a two-second loop">

## Run the sample

Install Git and [Node.js](https://nodejs.org/) 22 or later. The editor, command line and MCP server use no extra npm packages.

```sh
git clone https://github.com/bryannamd/motion-workshop.git
cd motion-workshop
node bin/motion-workshop.js new outputs/tori.json --sample tori
node bin/motion-workshop.js preview outputs/tori.json --mode motion --frames 8
node bin/motion-workshop.js export outputs/tori.json --format webp --size 256 --fps 24
```

Open `outputs/tori.webp` to see 48 frames in a two-second loop. Keep `outputs/tori.json` for editing.
Use `--format sheet` for a PNG atlas with JSON timing data, `frames` for individual PNG files, or `svg` for CSS animation.

## Connect an AI client

From the repository directory, run the command for your client. These examples use a macOS or Linux shell.

Claude Code

```sh
claude mcp add --scope user motion-workshop -- "$(command -v node)" "$PWD/mcp/server.js"
```

Codex

```sh
codex mcp add motion-workshop -- "$(command -v node)" "$PWD/mcp/server.js"
```

For Antigravity and other JSON clients, add this entry to the MCP configuration. Replace both paths with absolute paths.

```json
{
  "mcpServers": {
    "motion-workshop": {
      "command": "/path/to/node",
      "args": ["/path/to/motion-workshop/mcp/server.js"]
    }
  }
}
```

The client starts the Model Context Protocol (MCP) server over standard input and output. Refresh the tool list and try this prompt.

> Use motion-workshop to create a new project with sample "tori". Show me eight frames from one loop.
> Run check_layers and inspect the shoulder joint. Export a transparent WebP at 256 pixels and 24 fps. Tell me where you saved it.

The server prepares layers, checks the seams and renders the animation. Your AI client supplies any new artwork.
Motion Workshop requires no image API key. Check your client's data policy before sharing private artwork. Project JSON files contain images.

## Edit in a browser

Run `npm start` and open the URL printed in the terminal. The default is [127.0.0.1:5173](http://127.0.0.1:5173).
The interface is in Korean. The web AI panel uses practice candidates.

1. Select **+ 내 그림** to load a PNG, WebP or JPEG. The command line and MCP accept PNG input.
2. Select **+ 부위 직접 그리기** to trace a part. Click **완료** to finish the outline.
3. Use **부위 편집** to move the pivot. Select **흔들기** to wave.
4. Choose **작업 저장** to save the project or **움직이는 WebP** to export it.

[View the editor](studio.png) · [Inspect eight sample frames](tori-motion.png)

Run `npm test` for the Node.js tests. The code uses the MIT license. The [Tori sample](../web/samples/) is available under [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
