import { templates } from "./templates.js";
import { simulatedModel } from "./simulation.js";

const $ = selector => document.querySelector(selector);
const config = $("#config");
const brief = $("#brief");
const menu = $("#template");
const simulationLabel = $("#mode").textContent;
let live = null;
let Engine;

brief.value = templates[menu.value].prompt;
menu.onchange = () => {
  if (!brief.value.trim() || Object.values(templates).some(t => t.prompt === brief.value)) {
    brief.value = templates[menu.value].prompt;
  }
};

$("#settings").onclick = () => config.showModal();
$("#close").onclick = () => config.close();
config.onclose = () => { $("#key").value = ""; };
$("#router").onchange = () => {
  $("#key").value = "";
  $("#model").value = $("#router").selectedIndex === 0 ? "gpt-4.1-mini" : "openai/gpt-4.1-mini";
};

$("#provider").onsubmit = event => {
  event.preventDefault();
  live = {
    routerOverride: $("#router").value,
    byokKey: $("#key").value.trim(),
    modelOverride: $("#model").value.trim()
  };
  $("#mode").textContent = "Live · " + new URL(live.routerOverride).host + " / " + live.modelOverride;
  config.close();
};
$("#demo").onclick = () => {
  live = null;
  $("#mode").textContent = simulationLabel;
  config.close();
};

function log(agent, message) {
  const item = document.createElement("li");
  const name = document.createElement("strong");
  name.textContent = $("#" + agent + " strong").textContent;
  item.append(name, document.createTextNode(message));
  $("ol").append(item);
}

function showEvent({ detail: event }) {
  const { kind, phase, agent, status } = event;
  if (kind === "tool" && phase === "end" && status === "error") {
    log("personal_agent", "A call to " + event.tool + " failed. The report may be incomplete.");
  }
  if (kind === "tool" && phase === "end" && status === "ok" &&
      event.tool === "website_read_template" && event.resultPreview?.includes('"status":"succeeded"')) {
    log("personal_agent", "Read the team template from this page.");
  }
  if (kind === "agent_result" && agent !== "personal_agent") log(agent, event.text);
  if (kind !== "agent") return;
  const node = $("#" + agent);
  const active = phase === "start";
  node.classList.toggle("working", active);
  $("#to-" + agent)?.classList.toggle("working", active);
  if (active) {
    const role = node.querySelector("strong").textContent;
    $("#status").textContent = role + " working";
    log(agent, agent === "personal_agent" ? "Accepted the brief." : "Received a task from your personal agent.");
  } else if (agent !== "personal_agent") {
    $("#status").textContent = "Reviewing";
  }
}

function setBusy(busy) {
  for (const field of [menu, brief, $("#send"), $("#settings")]) field.disabled = busy;
  $("#send span").textContent = busy ? "Working…" : "Run team";
}

async function loadTeam() {
  const engine = new Engine({ originUrl: new URL("./", import.meta.url).href, ...live });
  const { network, manifest } = await engine.loadTop();
  if (network.findFrontMan() !== manifest.networks[0].front_man) throw new Error("Invalid front agent");
  return engine;
}

$("#task").onsubmit = async event => {
  event.preventDefault();
  const task = brief.value.trim();
  if ($("#send").disabled) return;
  if (!task) {
    brief.value = "";
    brief.reportValidity();
    return;
  }
  const template = templates[menu.value];
  setBusy(true);
  $("#answer").textContent = "";
  $("#error").hidden = true;
  $("article").hidden = true;
  $("ol").replaceChildren();
  $("#request").textContent = menu.selectedOptions[0].text + " · " + task;
  $("#activity").hidden = false;
  if (matchMedia("(max-width: 760px)").matches) $(".map").scrollIntoView();
  $("#source").textContent = live ? $("#mode").textContent :
    task === template.prompt ? "Scripted example" : "Generic outline · Scripted example";
  $("#status").textContent = "Starting";
  try {
    const engine = await loadTeam();
    if (!live) engine.top.llm.chat = simulatedModel(engine, template, task);
    engine.trace.addEventListener("event", showEvent);
    const answer = await engine.run(task);
    if (!answer.trim()) throw new Error("Empty report");
    $("#answer").textContent = answer;
    $("article").hidden = false;
    $("#status").textContent = "Report ready";
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    $("article").scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
  } catch {
    $("#status").textContent = "Stopped";
    $("#error").textContent = live
      ? "No report returned. Check your key, model and provider access, then run the team again."
      : "The team could not finish. Check the site files and reload to retry.";
    $("#error").hidden = false;
    $("#error").scrollIntoView({ block: "nearest" });
  } finally {
    setBusy(false);
  }
};

brief.onkeydown = event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#task").requestSubmit();
  }
};

$("#download").onclick = () => {
  const lines = Array.from($("ol").children, item => item.firstChild.textContent + " — " + item.lastChild.textContent);
  const report = [$("#source").textContent, $("#request").textContent, ...lines, $("#answer").textContent].join("\n\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([report], { type: "text/plain" }));
  link.download = "roppo-report.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

try {
  ({ Engine } = await import("./runtime/engine.js"));
  await loadTeam();
  $("#status").textContent = "Ready";
  setBusy(false);
} catch {
  $("#status").textContent = "Unavailable";
  $("#error").textContent = "The agent network could not load. Reload the page or check the deployment.";
  $("#error").hidden = false;
}
