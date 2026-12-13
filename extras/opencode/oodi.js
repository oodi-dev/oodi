// Installed by oodi skill setup.
export default async () => {
  if (process.env.OODI_CHAT_HOST) return {}
  const { OODI_API_URL, OODI_PANE_ID, OODI_AUTH_TOKEN } = process.env
  if (!OODI_API_URL || !OODI_PANE_ID || !OODI_AUTH_TOKEN) return {}

  const url = OODI_API_URL + "/api/panes/" + OODI_PANE_ID + "/notify"
  const parents = new Map()
  const busy = new Set()
  let pending = Promise.resolve()

  return {
    async event({ event: { type, properties: p } }) {
      const sessionID = p?.sessionID ?? p?.info?.id ?? p?.part?.sessionID
      if (!sessionID) return
      if (type === "session.deleted") {
        parents.delete(sessionID)
        busy.delete(sessionID)
        return
      }
      if ((type === "session.created" || type === "session.updated") && p.info?.parentID) {
        parents.set(sessionID, p.info.parentID)
      }

      // Send only status fields, never prompts or tool output.
      const properties = { sessionID }
      // Child prompts block the root TUI. Only the root owns the turn.
      if (parents.has(sessionID)) {
        if (type.startsWith("session.")) return
        for (let depth = 0; parents.has(properties.sessionID); depth++) {
          if (depth >= parents.size) return
          properties.sessionID = parents.get(properties.sessionID)
        }
      }
      switch (type) {
        case "session.created":
          break
        case "session.status":
          if (p.status.type !== "busy" || busy.has(sessionID)) return
          busy.add(sessionID)
          properties.status = p.status
          break
        case "permission.asked":
        case "question.asked":
          if (type === "permission.asked") {
            properties.permission = p.permission
            properties.patterns = p.patterns
          }
          if (p.tool?.callID) properties.tool = { callID: p.tool.callID }
          else properties.id = p.id
          break
        case "permission.replied":
        case "question.replied":
        case "question.rejected":
          properties.requestID = p.requestID
          break
        case "message.part.updated": {
          const part = p.part
          if (part.type !== "tool" || !["completed", "error"].includes(part.state.status)) return
          properties.part = { type: "tool", callID: part.callID, state: { status: part.state.status } }
          break
        }
        case "session.error":
          busy.delete(sessionID)
          properties.error = { name: p.error?.name }
          break
        case "session.idle":
          // Errors also emit idle.
          if (!busy.delete(sessionID)) return
          break
        default:
          return
      }

      // The event bus does not wait for plugins. Preserve delivery order.
      pending = pending.then(() => fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + OODI_AUTH_TOKEN,
          "X-Oodi-Agent-Pid": String(process.pid),
        },
        redirect: "error",
        signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ type, properties }),
      })).catch(() => {})
      return pending
    },
  }
}
