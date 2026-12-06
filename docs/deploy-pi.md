# Deploy Jeopardy to the Raspberry Pi

CI runs on GitHub-hosted runners and publishes the tested Linux ARM64 image to
GHCR on successful pushes to master. The commit SHA is its tag, and the CI
summary shows the image digest. The **Deploy Jeopardy** workflow defaults to
the selected branch's latest commit at dispatch and accepts a full commit SHA
to deploy a specific build. It sends the verified digest to the Pi.

## GitHub and Tailscale setup

1. Require the **backend tests**, **frontend tests**, **Deployment checks**,
   and **ARM64 image smoke test** checks on master. Require changes through a
   pull request.
2. Make the Jeopardy GHCR package public after its first successful publication
   so the Pi can pull and verify it without a registry credential.
3. Create a GitHub **production** environment that allows deployments only
   from the master branch. Set **JEOPARDY_DEPLOY_HOST**, **TAILSCALE_CLIENT_ID**,
   **TAILSCALE_AUDIENCE**, **JEOPARDY_SSH_KEY**, and **JEOPARDY_SSH_KNOWN_HOSTS**
   as environment secrets so GitHub masks their values in logs. Verify the
   Pi's SSH host key through a trusted administrator session before storing it.
4. Configure Tailscale workload identity federation with a subject scoped to
   the production environment of henrik-palm/jeopardy and the
   **tag:jeopardy-deploy** tag. Give the tag access only to TCP port 22 on the
   Pi. Check the effective policy for overlapping grants.

## Pi setup

The deployment command is specific to the installed Jeopardy project
**jeopardy-isolated-mrpe6c7z**. Install Docker Compose, Python 3, curl, and an
up-to-date GitHub CLI with OCI attestation verification. Use an administrator
session to install the following from the reviewed checkout.

| Source | Destination | Owner and mode |
| --- | --- | --- |
| scripts/deploy/jeopardy-deploy | /usr/local/sbin/jeopardy-deploy | root, 0755 |
| docker-compose.traefik.yml | /etc/jeopardy/docker-compose.traefik.yml | root, 0644 |
| scripts/deploy/compose.local.yml | /etc/jeopardy/compose.local.yml | root, 0644 |
| Existing Jeopardy .env on the Pi | /etc/jeopardy/.env | root, 0600 |

Make **/etc/jeopardy** and **/var/lib/jeopardy-deploy** root-owned directories
with mode 0700. Confirm the local override matches the existing resource
limits and references the existing volume. Copy the environment file without
printing it. The original source checkout and application volume can stay in
place.

Create a dedicated **jeopardy-deploy** Unix account with a locked password, a
shell suitable for OpenSSH forced commands, and no Docker group membership.
Install the CI public key in its administrator-owned authorized_keys file with
these options.

    restrict,command="/usr/bin/sudo -n /usr/local/sbin/jeopardy-deploy" ssh-ed25519 <public key>

The account must have no other SSH keys or privileged commands. Add the
following via visudo, which permits the fixed command with zero arguments.

    jeopardy-deploy ALL=(root) NOPASSWD: /usr/local/sbin/jeopardy-deploy ""

A deployment sends a single digest line via stdin. The command verifies the
image against the fixed repository and the CI workflow on master. It uses
administrator-owned Compose files for both the new image and rollback. Updating
Compose, the shared proxy, or secrets is an administrator task.

## Release procedure

1. Wait for the master CI run to publish the image. Pick a time between games.
   For a release that migrates data, take and verify an off-Pi backup first
   using the [container backup instructions](containers.md#data-upgrades-and-backup).
2. Run **Deploy Jeopardy** from master. Leave the commit field blank to deploy
   the latest commit on master or supply a full commit SHA from CI to deploy
   a specific build.
3. Check the workflow result and sign in to confirm the expected boards are
   present. The script checks health, the player page, Socket.IO, and the admin
   access gate. A failed health or route check restores the prior image, then
   reports a failed run.

If SSH disconnects during a container change, the next deploy uses the pending
deployment record to restore the previous image before proceeding. Keep the
previous image locally available. Restoring a data backup is an administrator
decision separate from image rollback.
