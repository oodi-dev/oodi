#!/bin/bash
# First boot runs this as root after provision.sh. Install Claude Code, agy,
# and Grok as ubuntu with their official installers, and Codex, OpenCode, and Copilot
# with npm. Codex alone would push the image past GitHub's 2 GiB limit.
# A failed agent doesn't stop the others; the exit status reports it.
set -o pipefail
# DNS can fail early in the first boot, so retry.
retry() { for _ in 1 2 3 4 5 6; do "$@" && return; sleep 10; done; return 1; }
# Run an installer script as ubuntu, with ~/.local/bin on PATH, where Claude
# Code and agy go and Grok links grok. A hung installer would hold up
# initialization until launch times out.
install_as_ubuntu() {
    retry timeout 600 su - ubuntu -c "set -o pipefail; mkdir -p ~/.local/bin &&
        export PATH=\"\$HOME/.local/bin:\$PATH\" && curl -fsSL $1 | bash"
}
status=0
# Its launcher runs without the native package npm may have left out, so
# check that it answers, before and after.
codex_runs() { /usr/local/bin/codex --version >/dev/null 2>&1; }
if ! codex_runs; then
    retry timeout 600 npm install -g --prefix /usr/local --no-fund --no-audit \
        @openai/codex >/dev/null && codex_runs || status=1
fi
opencode_runs() { su - ubuntu -c "/usr/local/bin/opencode --version" >/dev/null 2>&1; }
if ! opencode_runs; then
    retry timeout 600 npm install -g --prefix /usr/local --no-fund --no-audit \
        opencode-ai@1 >/dev/null && opencode_runs || status=1
fi
copilot_runs() { su - ubuntu -c "/usr/local/bin/copilot --version" >/dev/null 2>&1; }
if ! copilot_runs; then
    retry timeout 600 npm install -g --prefix /usr/local --no-fund --no-audit \
        @github/copilot >/dev/null && copilot_runs || status=1
fi
install_as_ubuntu https://claude.ai/install.sh || status=1
install_as_ubuntu https://antigravity.google/cli/install.sh || status=1
# Grok's unified build: oodi's chats need 2.0.9+, which the stock build
# (1.0.x) isn't.
install_as_ubuntu https://x.ai/cli/unified/install.sh || status=1
exit $status
