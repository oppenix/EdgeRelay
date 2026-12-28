import { DoubleRatchet, generateKeyPair } from "../../packages/core/src/crypto/index.ts";

async function main() {
  let aliceOnline = true;
  let bobOnline = true;
  const offlineMailbox: Array<{ to: string; mid: string; envelope: any }> = [];

  const sharedSecret = crypto.getRandomValues(new Uint8Array(32));
  const bobInitialKeys = await generateKeyPair();

  const aliceRatchet = await DoubleRatchet.initAlice(sharedSecret, bobInitialKeys.publicKey);
  const bobRatchet = await DoubleRatchet.initBob(sharedSecret, bobInitialKeys);

  const logsContainer = document.getElementById("protocol-logs")!;
  const aliceMessages = document.getElementById("alice-messages")!;
  const bobMessages = document.getElementById("bob-messages")!;

  function addLog(tag: string, typeClass: string, title: string, detail: string) {
    const entry = document.createElement("div");
    entry.className = "log-entry";

    const tagEl = document.createElement("span");
    tagEl.className = `log-tag ${typeClass}`;
    tagEl.textContent = tag;

    const titleEl = document.createElement("div");
    titleEl.style.fontWeight = "500";
    titleEl.textContent = title;

    const detailEl = document.createElement("div");
    detailEl.className = "log-cipher";
    detailEl.textContent = detail;

    entry.append(tagEl, titleEl, detailEl);
    logsContainer.prepend(entry);
  }

  function renderMessage(container: HTMLElement, text: string, isSelf: boolean, status: string = "stored", mid: string = "") {
    const msg = document.createElement("div");
    msg.className = `message ${isSelf ? 'outgoing' : 'incoming'}`;
    if (mid) msg.dataset.mid = mid;

    const textEl = document.createElement("div");
    textEl.textContent = text;

    const metaEl = document.createElement("div");
    metaEl.className = "msg-meta";

    const timeEl = document.createElement("span");
    timeEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    metaEl.appendChild(timeEl);

    if (isSelf) {
      const tickEl = document.createElement("span");
      const tickStr = status === 'read' ? '✓✓' : status === 'delivered' ? '✓✓' : '✓';
      const tickClass = status === 'read' ? 'read' : status === 'delivered' ? 'delivered' : '';
      tickEl.className = `tick ${tickClass}`;
      tickEl.textContent = tickStr;
      metaEl.appendChild(tickEl);
    }

    msg.append(textEl, metaEl);
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
  }

  function updateTick(container: HTMLElement, mid: string, status: string) {
    const msg = container.querySelector(`[data-mid="${mid}"]`) as HTMLElement | null;
    if (msg) {
      const tickSpan = msg.querySelector(".tick") as HTMLElement | null;
      if (tickSpan) {
        tickSpan.textContent = status === 'read' ? '✓✓' : status === 'delivered' ? '✓✓' : '✓';
        tickSpan.className = `tick ${status}`;
      }
    }
  }

  // Alice Sends Message
  async function aliceSend() {
    const input = document.getElementById("alice-input") as HTMLInputElement;
    const text = input.value.trim();
    if (!text) return;
    input.value = "";

    const mid = "msg_" + Math.random().toString(36).substring(2, 8);
    const envelope = await aliceRatchet.encrypt(text);

    renderMessage(aliceMessages, text, true, "stored", mid);
    addLog("SEND", "send", `Alice → Bob (${mid})`, `Cipher: ${envelope.ciphertext.substring(0, 36)}... [IV: ${envelope.iv}]`);

    if (bobOnline) {
      setTimeout(async () => {
        const decrypted = await bobRatchet.decrypt(envelope);
        renderMessage(bobMessages, decrypted, false);
        addLog("DELIVER", "deliver", `Broker → Bob: Delivered in <12ms`, `Decrypted: "${decrypted}"`);

        updateTick(aliceMessages, mid, "delivered");
        addLog("ACK", "ack", `Bob → Alice: Double Tick (✓✓)`, `Mid: ${mid} [Delivered]`);
      }, 150);
    } else {
      offlineMailbox.push({ to: "bob", mid, envelope });
      addLog("MAILBOX", "ack", `Bob Offline → Ephemeral Mailbox (7-Day TTL)`, `Saved in DO ephemeral storage. 0 database reads.`);
    }
  }

  // Bob Sends Message
  async function bobSend() {
    const input = document.getElementById("bob-input") as HTMLInputElement;
    const text = input.value.trim();
    if (!text) return;
    input.value = "";

    const mid = "msg_" + Math.random().toString(36).substring(2, 8);
    const envelope = await bobRatchet.encrypt(text);

    renderMessage(bobMessages, text, true, "stored", mid);
    addLog("SEND", "send", `Bob → Alice (${mid})`, `Cipher: ${envelope.ciphertext.substring(0, 36)}... [IV: ${envelope.iv}]`);

    if (aliceOnline) {
      setTimeout(async () => {
        const decrypted = await aliceRatchet.decrypt(envelope);
        renderMessage(aliceMessages, decrypted, false);
        addLog("DELIVER", "deliver", `Broker → Alice: Delivered in <10ms`, `Decrypted: "${decrypted}"`);

        updateTick(bobMessages, mid, "delivered");
        addLog("ACK", "ack", `Alice → Bob: Double Tick (✓✓)`, `Mid: ${mid} [Delivered]`);
      }, 150);
    } else {
      offlineMailbox.push({ to: "alice", mid, envelope });
    }
  }

  // Toggle Bob Online / Offline
  const bobToggleBtn = document.getElementById("bob-toggle-btn") as HTMLButtonElement;
  bobToggleBtn.addEventListener("click", async () => {
    bobOnline = !bobOnline;
    const statusSpan = document.getElementById("bob-status") as HTMLElement;
    if (bobOnline) {
      bobToggleBtn.textContent = "Disconnect Bob";
      bobToggleBtn.classList.remove("offline");
      statusSpan.textContent = "Online (RAM Route)";
      statusSpan.style.color = "var(--accent)";
      addLog("HELLO", "ratchet", `Bob Reconnected: Draining Mailbox`, `Fetching uncollected envelopes...`);

      const remaining: typeof offlineMailbox = [];
      while (offlineMailbox.length > 0) {
        const item = offlineMailbox.shift()!;
        if (item.to === "bob") {
          const decrypted = await bobRatchet.decrypt(item.envelope);
          renderMessage(bobMessages, decrypted, false);
          updateTick(aliceMessages, item.mid, "delivered");
          addLog("PURGE", "ack", `Envelope ${item.mid} Purged from Mailbox`, `Zero permanent storage footprint.`);
        } else {
          remaining.push(item);
        }
      }
      offlineMailbox.push(...remaining);
    } else {
      bobToggleBtn.textContent = "Reconnect Bob";
      bobToggleBtn.classList.add("offline");
      statusSpan.textContent = "Offline (Simulating Closed App)";
      statusSpan.style.color = "var(--danger)";
      addLog("PRESENCE", "ack", `Bob Disconnected`, `Socket entered hibernation.`);
    }
  });

  // Toggle Alice Online / Offline
  const aliceToggleBtn = document.getElementById("alice-toggle-btn") as HTMLButtonElement;
  aliceToggleBtn.addEventListener("click", async () => {
    aliceOnline = !aliceOnline;
    const statusSpan = document.getElementById("alice-status") as HTMLElement;
    if (aliceOnline) {
      aliceToggleBtn.textContent = "Disconnect Alice";
      aliceToggleBtn.classList.remove("offline");
      statusSpan.textContent = "Online (RAM Route)";
      statusSpan.style.color = "var(--accent)";
      addLog("HELLO", "ratchet", `Alice Reconnected: Draining Mailbox`, `Fetching uncollected envelopes...`);

      const remaining: typeof offlineMailbox = [];
      while (offlineMailbox.length > 0) {
        const item = offlineMailbox.shift()!;
        if (item.to === "alice") {
          const decrypted = await aliceRatchet.decrypt(item.envelope);
          renderMessage(aliceMessages, decrypted, false);
          updateTick(bobMessages, item.mid, "delivered");
          addLog("PURGE", "ack", `Envelope ${item.mid} Purged from Mailbox`, `Zero permanent storage footprint.`);
        } else {
          remaining.push(item);
        }
      }
      offlineMailbox.push(...remaining);
    } else {
      aliceToggleBtn.textContent = "Reconnect Alice";
      aliceToggleBtn.classList.add("offline");
      statusSpan.textContent = "Offline (Simulating Closed App)";
      statusSpan.style.color = "var(--danger)";
      addLog("PRESENCE", "ack", `Alice Disconnected`, `Socket entered hibernation.`);
    }
  });

  document.getElementById("alice-send-btn")!.addEventListener("click", aliceSend);
  document.getElementById("bob-send-btn")!.addEventListener("click", bobSend);

  (document.getElementById("alice-input") as HTMLInputElement).addEventListener("keydown", (e) => {
    if (e.key === "Enter") aliceSend();
  });
  (document.getElementById("bob-input") as HTMLInputElement).addEventListener("keydown", (e) => {
    if (e.key === "Enter") bobSend();
  });
}

main().catch(console.error);
