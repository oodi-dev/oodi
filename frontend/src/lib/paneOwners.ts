/** Names of the members owning a window's panes (team mode), in pane order. */
export function windowOwners(panes: { owner?: string }[], names: Map<string, string>): string[] {
  const owners: string[] = [];
  for (const pane of panes) {
    const name = pane.owner && names.get(pane.owner);
    if (name && !owners.includes(name)) owners.push(name);
  }
  return owners;
}
