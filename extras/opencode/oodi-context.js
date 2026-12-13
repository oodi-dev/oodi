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
  let session, pane
  return {
    async "experimental.chat.system.transform"({ sessionID }, output) {
      if (!sessionID) return
      if (session !== sessionID) {
        session = sessionID
        pane = context()
      }
      const text = await pane
      if (text) output.system.push(text)
    },
  }
}
