// Installed by oodi skill setup.
import { execFile } from "node:child_process"
import { promisify } from "node:util"

export default async () => {
  if (!process.env.OODI_PANE_ID) return {}

  async function context() {
    try {
      const { stdout } = await promisify(execFile)(
        process.env.OODI_BIN || "oodi",
        ["skill", "context", "--agent", "opencode"],
        { timeout: 5000 },
      )
      return JSON.parse(stdout).hookSpecificOutput.additionalContext
    } catch {
      return ""
    }
  }

  // OpenCode rebuilds the system prompt on every model call.
  const panes = new Map()
  const children = new Set()
  return {
    async event({ event: { type, properties: p } }) {
      const id = p?.sessionID ?? p?.info?.id
      if (type === "session.deleted") {
        panes.delete(id)
        children.delete(id)
      } else if ((type === "session.created" || type === "session.updated") && p.info?.parentID) {
        children.add(id)
      }
    },
    async "experimental.chat.system.transform"({ sessionID }, output) {
      if (!sessionID || children.has(sessionID)) return
      if (!panes.has(sessionID)) panes.set(sessionID, context())
      const text = await panes.get(sessionID)
      if (text) output.system.push(text)
    },
  }
}
