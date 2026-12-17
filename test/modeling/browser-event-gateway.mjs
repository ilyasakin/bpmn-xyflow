/** API import is setup only. All edits and XML export/reopen use native input. */
import assert from 'node:assert/strict';
import { createAnchorHarness } from '../helpers/anchor-ux-browser.mjs';
import { endpoint } from '../helpers/anchor-followup-controls.mjs';
import { eventGatewayFixture } from '../helpers/event-gateway-fixture.mjs';

const h = createAnchorHarness({
  port: Number(process.env.BPMN_EVENT_GATEWAY_PORT || 5498),
  output: 'test-artifacts/event-gateway'
});
const attach = '.bpmn-xyflow-context-pad button[title="Attach boundary event"]';

async function exercise(page, name, action) {
  const flows = [ [ 'Old', 'A', 'R' ] ];
  if (action !== 'connect') flows.push([ 'First', 'H', 'R' ]);
  const xml = eventGatewayFixture(flows, { boundary: true });
  const warnings = await page.evaluate(async xml => {
    const result = await window.modeler.importXML(xml);
    window.modeler.setViewport({ x: 200, y: 100, zoom: 1 });
    return result.warnings.map(warning => warning.message);
  }, xml);
  assert.deepEqual(warnings, []);
  await h.settle(page);
  const before = await h.state(page);
  assert.ok(before.edges.Old && before.edges.Expire && before.parsed.elementsById.Timeout);
  await h.save(page, name + '-before', { action });
  if (action === 'connect') {
    const to = h.screen(before, { x: 561, y: 190 });
    const from = await h.contextConnect(page, 'G');
    assert.equal((await h.hit(page, to)).id, 'R');
    await h.drag(page, from, to, { cancel: true });
    await h.noChange(page, before, 'Escape while previewing does not remove old branch or timer');
    await h.drag(page, await h.contextConnect(page, 'G'), to);
  } else if (action === 'replace') {
    await h.selectNode(page, 'H');
    await h.clickButton(page, '.bpmn-xyflow-context-pad button[title^="Change type"]');
    await h.clickButton(page, '[role="menuitem"][data-action="replace-with-event-based-gateway"]');
  } else {
    const from = await endpoint(h, page, 'First', 'source');
    await h.drag(page, from, h.screen(before, { x: 224, y: 205 }));
  }
  const after = await h.state(page), source = action === 'replace' ? 'H' : 'G';
  const active = Object.values(after.edges).find(edge => edge.source === source && edge.target === 'R');
  assert.ok(active);
  assert.equal(after.parsed.elementsById[source].$type, 'bpmn:EventBasedGateway');
  assert.equal(after.input.findLast(event => event.type === 'mouseup')?.trusted, true);
  assert.deepEqual(after.edges.Finish, before.edges.Finish);
  assert.equal(!!after.edges.Old, action === 'reconnect', 'only creation and replacement change competing incoming flows');
  if (action === 'reconnect') assert.deepEqual(after.edges.Old, before.edges.Old);
  assert.equal(after.edges.Expire, undefined);
  assert.equal(after.parsed.elementsById.Timeout, undefined);
  assert.equal(await page.$('[data-element-id="Timeout"], [data-element-id="Expire"]'), null);
  await h.renderEnds(page, active.id);
  await h.history(page, before, after);
  await h.selectNode(page, 'R');
  assert.equal(await page.$(attach), null);
  await h.save(page, name + '-committed', { action, active });
  await h.reopenThroughVisibleReference(page, after, name);
  return { action, active, independentReopen: true, undoRedo: true };
}

try {
  await h.start();
  for (const action of [ 'connect', 'replace', 'reconnect' ]) {
    await h.run('event-gateway', action, 'local', 'Empty diagram', (page, name) => exercise(page, name, action));
  }
  assert.equal(h.results.filter(result => result.status === 'passed').length, 3);
} finally {
  await h.stop();
}
