# 24/7 Free Hosting Guide (Oracle Cloud Always Free)

Running `npm run dev` on your Windows PC only works while your computer is awake. Follow these steps to host your WhatsApp AI Agent **24/7 for \$0** on **Oracle Cloud Always Free**.

---

## Step 1: Create an Oracle Cloud Free Account
1. Go to [cloud.oracle.com](https://cloud.oracle.com/) and click **Start for free**.
2. Sign up with your email and select your **Home Region** (pick one close to you, e.g., **Hyderabad** or **Mumbai** for India).
   > **Important:** You can only create Always Free resources in your Home Region, and you cannot change it later.
3. Complete identity/card verification (Oracle does not charge for Always Free tier resources).

---

## Step 2: Create an Always Free Ubuntu VM
1. In the Oracle Cloud Console, open the top-left **☰ Menu → Compute → Instances → Create instance**.
2. **Name:** `whatsapp-agent`
3. **Image & Shape:**
   - **Image:** Click **Change image** → choose **Canonical Ubuntu** (e.g., **Ubuntu 24.04 Minimal** or **22.04**).
   - **Shape:** Click **Change shape** → **Specialty and previous generation** → select **`VM.Standard.E2.1.Micro`** *(Always Free eligible, 1 GB RAM)* — or **Ampere (`VM.Standard.A1.Flex`)** *(Always Free up to 4 OCPUs / 24 GB RAM)*.
4. **Add SSH Keys:**
   - Select **Generate a key pair for me** and click **Save private key** (e.g., `oracle-agent.key`) and **Save public key**. Keep `oracle-agent.key` safe!
5. Click **Create** and wait ~1 minute until the status turns **Running**.
6. Copy the **Public IP address** shown on the instance details page.

---

## Step 3: Connect to Your VM via SSH (from Windows PowerShell)
Open PowerShell on your Windows PC and run (replace `<PUBLIC_IP>` and the path to your `.key` file):
```powershell
ssh -i "$HOME\Downloads\oracle-agent.key" ubuntu@<PUBLIC_IP>
```
Type `yes` if asked to trust the host fingerprint.

---

## Step 4: Install Node.js 24 & `pm2` on the VM
Once inside the Ubuntu VM, run:
```bash
sudo apt-get update && sudo apt-get upgrade -y
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version   # should show v24.x
sudo npm install -g pm2
```

---

## Step 5: Upload Your Project & Sessions from Windows
On your **Windows PC** (in a new PowerShell window, **not** inside SSH), copy your project folder—including `.env`, `auth_info/` (WhatsApp session), and `data/` (SQLite DB + Google OAuth tokens)—so you don't have to re-link WhatsApp or re-authorize Google:

```powershell
# 1. Create the target folder on the VM
ssh -i "$HOME\Downloads\oracle-agent.key" ubuntu@<PUBLIC_IP> "mkdir -p ~/whatsapp-agent"

# 2. Copy your code, .env, WhatsApp session, and Google/SQLite data
scp -i "$HOME\Downloads\oracle-agent.key" -r `
  "C:\Users\yaswa\Downloads\What's up, agent\src" `
  "C:\Users\yaswa\Downloads\What's up, agent\scripts" `
  "C:\Users\yaswa\Downloads\What's up, agent\package.json" `
  "C:\Users\yaswa\Downloads\What's up, agent\package-lock.json" `
  "C:\Users\yaswa\Downloads\What's up, agent\tsconfig.json" `
  "C:\Users\yaswa\Downloads\What's up, agent\.env" `
  "C:\Users\yaswa\Downloads\What's up, agent\auth_info" `
  "C:\Users\yaswa\Downloads\What's up, agent\data" `
  ubuntu@<PUBLIC_IP>:~/whatsapp-agent/
```

> **Tip:** Before running the cloud copy, stop `npm run dev` on your local PC so two instances don't fight over the same WhatsApp `auth_info` session.

---

## Step 6: Build & Start 24/7 with `pm2`
Back in your **Ubuntu SSH terminal**:
```bash
cd ~/whatsapp-agent
npm ci
npm run build
pm2 start dist/index.js --name whatsapp-agent
```

Make it **auto-restart on VM reboot**:
```bash
pm2 save
pm2 startup
```
*(Copy and run the `sudo env PATH=...` command that `pm2 startup` prints!)*

---

## Step 7: Verify It’s Running
```bash
pm2 status
pm2 logs whatsapp-agent --lines 30
```
You should see:
```text
[Scheduler] Morning briefing scheduled daily at 08:00 (Asia/Kolkata)
[Scheduler] Evening digest scheduled daily at 20:00 (Asia/Kolkata)
[WhatsApp] Connected and ready! (mode=OWNER-ONLY)
```

Your agent is now running **24/7 in the cloud for \$0**—even when your Windows PC is completely turned off!
