# Move your first card in 10 minutes

Start Visiban on your own computer, create a board, add a card, move it, and read the history that move left behind.

**Why it matters:** The history is what you get over a plain board. Every move records who made it, when, and from where, and analytics are built from those records.

**You need:** Git, Docker, and Docker Compose. This is the local development stack, for trying Visiban. For a server, use [Install in production](installation.md) or [Kubernetes (Helm)](kubernetes.md).

The steps follow the current development version <span class="vb-version" title="Added in 1.3">1.3+</span>. Earlier releases use some different labels.

## 1. Start Visiban

```bash
git clone https://gitlab.com/visiban/visiban.git && cd visiban
cp .env.example .env
# Edit .env and set DJANGO_SECRET_KEY
docker compose up --build
```

The first build takes a few minutes. [Try Visiban locally](local-install.md) covers ports and using an address other than `localhost`.

## 2. Log in

In a second terminal, in the same folder, read the one-time admin password:

```bash
docker compose exec backend cat /tmp/visiban_admin_password
```

Open `http://localhost:5173`. Enter `admin` and that password, then click **Sign in**. On the **Change your password** screen, enter the password from above as **Temporary password**, type a new one of at least 12 characters in **New password** and **Confirm new password**, and click **Set new password**.

No password file? See [First boot](first-boot.md#no-password-file-reset-the-password).

## 3. Create a board

1. Click **Create a board**. (If you already have boards, click **New board**.)
2. Enter a **Board name**.
3. Pick the **Sales Pipeline** template.
4. Under **First Account (swimlane)**, enter a name such as `Acme Corp`. A swimlane is a row on the board, and you need one to hold a card.
5. Click **Create Board**. On your first board, **Add three example cards** is already ticked; clear the cards later with **Clear examples**, or untick it to start empty.

A guided tour starts on your first board. Click **Skip tour** for now.

The template already counts **Closed Won** and **Closed Lost** as completed, which analytics depend on. On your own columns, set it yourself: [Marking the Done column](board-setup.md#marking-the-done-column).

## 4. Add a card

1. Click the empty cell where the **Prospect** column meets your swimlane.
2. Type a title in **Card title…**.
3. Click **Add card**.

In this template, new cards start in **Prospect**.

## 5. Move the card

Drag the card from **Prospect** to **Qualified**.

## 6. See the history

Click the card, then open the **Comments and history** tab. The timeline shows the card being created in Prospect and the move **Prospect → Qualified**, with your name and the time.

Every move on the board is also in one place: click **Activity** in the board header, then **Full history**.

## Next

**Next:** [Set up your own board](board-setup.md): columns, and which of them count as completed. **Go deeper:** [Card history](../features/card-history.md), [Analytics](../features/analytics.md), and [Invite your team](first-boot.md#inviting-your-team).
