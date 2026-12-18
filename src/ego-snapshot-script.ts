interface EgoControl {
  fingerprint: string
  id: number
  css?: string
}

export interface EgoObservation {
  target: string
  document: string
  digest: string
  focus?: string
  context?: number
  controls: Record<string, EgoControl>
}

/** Runs inside the Ego SDK process, with control identities kept out of the model's snapshot. */
export const egoSnapshotScript = String.raw`
const stale = () => { throw Error('browser_stale_snapshot'); };
const documentKey = async page => {
  const {frameTree:{frame}} = await page.cdp('Page.getFrameTree');
  return JSON.stringify([frame.id, frame.loaderId, await page.url()]);
};

function snapshotControls(snapshot) {
  const controls = [];
  let frameIndent;
  for (const line of snapshot.split('\n')) {
    const label = line.trimStart();
    const indent = line.length - label.length;
    if (frameIndent !== undefined && indent > frameIndent) continue;
    frameIndent = undefined;
    if (/^(?:iframe|frame)\b/i.test(label)) {
      frameIndent = indent;
      continue;
    }
    const match = /\[ref=(\d+), loc=(css:|role:)(.+)\]\s*$/.exec(line);
    if (!match) continue;
    controls.push({ref:match[1], type:match[2], locator:match[3],
      label:line.slice(0,match.index).trim()});
  }
  return controls;
}

// The isolated world shares DOM nodes but does not expose the IDs to page JavaScript.
function identifyControls(selectors) {
  const ids = globalThis.roppoControlIds ??= {nodes:new WeakMap(), next:0};
  const identity = node => {
    if (!node) return null;
    if (!ids.nodes.has(node)) ids.nodes.set(node, ++ids.next);
    return ids.nodes.get(node);
  };
  let focus = document.activeElement;
  while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement;
  return {
    focus: /^(IFRAME|FRAME)$/.test(focus?.tagName ?? '') ? null : identity(focus),
    controls: selectors.map(selector => {
      try {
        const matches = document.querySelectorAll(selector);
        return matches.length === 1 ? identity(matches[0]) : null;
      } catch { return null; }
    }),
  };
}

async function readSnapshot(page, options) {
  const document = await documentKey(page);
  const snapshot = await page.snapshot(options);
  const {createHash} = await import('node:crypto');
  const items = snapshotControls(snapshot);
  const css = items.filter(control => control.type === 'css:');
  const roles = items.filter(control => control.type === 'role:');
  const [frameId] = JSON.parse(document);
  const world = await page.cdp('Page.createIsolatedWorld',{frameId, worldName:'roppo-snapshot'}).catch(()=>undefined);
  const executionContextId = world?.executionContextId;
  const [identities, accessible] = executionContextId === undefined ? [] : await Promise.all([
    page.cdp('Runtime.evaluate',{contextId:executionContextId, returnByValue:true,
      expression:'(' + identifyControls.toString() + ')(' + JSON.stringify(css.map(control=>control.locator)) + ')'}).catch(()=>undefined),
    roles.length ? page.cdp('Accessibility.getFullAXTree').catch(()=>undefined) : undefined,
  ]);
  if (await documentKey(page) !== document) stale();
  const controls = {};
  const observed = identities?.result?.value;
  if (observed) {
    for (const [index, control] of css.entries()) {
      const id = observed.controls[index];
      if (id != null) controls[control.ref] = {id,css:control.locator,
        fingerprint:JSON.stringify([control.label, control.type, control.locator, executionContextId, id])};
    }
  }
  const byName = new Map();
  for (const node of accessible?.nodes ?? []) {
    if (node.ignored || !node.backendDOMNodeId) continue;
    const key = JSON.stringify([node.role?.value, node.name?.value]);
    byName.set(key, byName.has(key) ? null : node.backendDOMNodeId);
  }
  for (const control of roles) {
    const locator = /^([\w-]+)\[name=("(?:[^"\\]|\\.)*")\]$/.exec(control.locator);
    if (!locator) continue;
    let name;
    try { name = JSON.parse(locator[2]); } catch { continue; }
    const id = byName.get(JSON.stringify([locator[1], name]));
    if (id != null) controls[control.ref] = {id,
      fingerprint:JSON.stringify([control.label, control.type, control.locator, id])};
  }
  return {snapshot, check:{target:page.targetId,document, digest:createHash('sha256').update(snapshot).digest('hex'),
    focus:observed?.focus == null ? undefined : executionContextId + ':' + observed.focus, context:executionContextId, controls}};
}

function resolveCssControl(selector, id) {
  const matches = document.querySelectorAll(selector);
  return matches.length === 1 && globalThis.roppoControlIds?.nodes.get(matches[0]) === id ? matches[0] : null;
}

async function actOnControl(page, check, control, action) {
  const {randomBytes} = await import('node:crypto');
  // The SDK's numeric refs expire on page updates even if the original DOM node survives.
  // Use a temporary unique selector on that exact node so a replacement cannot be clicked.
  const attribute = 'data-roppo-' + randomBytes(12).toString('hex');
  const selector = '[' + attribute + ']';
  let objectId;
  try {
    let marked;
    try {
      if (control.css) {
        const {result} = await page.cdp('Runtime.evaluate',{contextId:check.context,
          expression:'(' + resolveCssControl.toString() + ')(...' + JSON.stringify([control.css,control.id]) + ')'});
        objectId = result.objectId;
      } else {
        const {object} = await page.cdp('DOM.resolveNode',{backendNodeId:control.id,executionContextId:check.context});
        objectId = object.objectId;
      }
      if (!objectId) stale();
      marked = await page.cdp('Runtime.callFunctionOn',{objectId,returnByValue:true,arguments:[{value:attribute}],
        functionDeclaration:'function(attribute) { if (!this.isConnected || this.nodeType !== 1) return false; this.setAttribute(attribute,""); return true; }'});
    } catch { stale(); }
    if (!marked?.result?.value) stale();
    await action('loc=css:'+selector);
  } finally {
    if (objectId) {
      await page.cdp('Runtime.callFunctionOn',{objectId,arguments:[{value:attribute}],
        functionDeclaration:'function(attribute) { this.removeAttribute(attribute); }'}).catch(()=>{});
      await page.cdp('Runtime.releaseObject',{objectId}).catch(()=>{});
    }
  }
}
`
