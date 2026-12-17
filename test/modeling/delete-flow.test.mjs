import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BpmnModdle } from 'bpmn-moddle';
import { setupDOM } from '../helpers/dom.mjs';

let dom, Local, Upstream, basic, artifact = 0;
before(async () => {
  dom = await setupDOM();
  ({ default: Local } = await dom.loadModule('/lib/Modeler.js'));
  ({ default: Upstream } = await dom.loadModule('/node_modules/bpmn-js/lib/Modeler.js'));
  basic = await readFile('test/fixtures/bpmn/basic.bpmn', 'utf8');
});
after(() => dom.cleanup());

async function editor(t, Modeler = Local, xml = basic) {
  const m = new Modeler({ container: dom.createContainer(), fitViewOnInit: false, palette: false, snap: false });
  t.after(() => m.destroy());
  assert.deepEqual((await m.importXML(xml)).warnings, []);
  return m;
}

async function verify(m) {
  const xml = await m.getXML();
  if (process.env.BPMN_XML_ARTIFACT_DIR) {
    await mkdir(process.env.BPMN_XML_ARTIFACT_DIR, { recursive: true });
    await writeFile(path.join(process.env.BPMN_XML_ARTIFACT_DIR, `delete-flow-${++artifact}.bpmn`), xml);
  }
  const parsed = await new BpmnModdle().fromXML(xml);
  assert.deepEqual(parsed.warnings, []);
  return xml;
}

const pathOf = edge => edge.waypoints.map(({ x, y }) => [ x, y ]);
function visible(edge) {
  return edge ? { id: edge.id, source: edge.source.id, target: edge.target.id, points: pathOf(edge) } : null;
}
async function undoRedo(m, before, after, check = () => {}) {
  for (let i = 0; i < 3; i++) {
    assert.equal(m.undo(), true);
    assert.equal(await m.getXML(), before);
    check();
    assert.equal(m.redo(), true);
    assert.equal(await m.getXML(), after);
  }
}

for (const [ name, destination ] of [
  [ 'horizontal', { x: 650, y: 120 } ],
  [ 'perpendicular', { x: 403, y: 320 } ],
  [ 'offset', { x: 650, y: 320 } ],
  [ 'bent', { x: 710, y: 420 } ],
  [ 'branch', { x: 650, y: 120 } ],
  [ 'join', { x: 650, y: 120 } ],
  [ 'annotation', { x: 650, y: 120 } ],
  [ 'loop', { x: 650, y: 120 } ]
]) {
  test('delete middle node vs bpmn-js: ' + name, async t => {
    const m = await editor(t);
    const source = name === 'loop' ? m.addShape('bpmn:Task', { x: 650, y: 120 }) : m.getElement('StartEvent_1');
    const middle = m.getElement('Task_1');
    const target = name === 'loop' ? source : m.addShape('bpmn:Task', destination);
    const incoming = m.connect(source, middle);
    const outgoing = m.connect(middle, target);
    if (name === 'bent') {
      m.updateWaypoints(incoming, [ { x: 209, y: 120 }, { x: 250, y: 120 }, { x: 250, y: 145 }, { x: 353, y: 145 } ]);
      m.updateWaypoints(outgoing, [ { x: 420, y: 160 }, { x: 420, y: 420 }, { x: 660, y: 420 } ]);
    }
    if (name === 'branch') m.connect(middle, m.addShape('bpmn:EndEvent', { x: 500, y: 340 }));
    if (name === 'join') m.connect(m.addShape('bpmn:Task', { x: 340, y: 400 }), middle);
    if (name === 'annotation') m.connect(middle, m.addShape('bpmn:TextAnnotation', { x: 420, y: 300 }));

    const xml = await verify(m);
    const local = await editor(t, Local, xml), up = await editor(t, Upstream, xml);
    const get = id => up.get('elementRegistry').get(id);
    const retained = local.getElement(incoming.id), original = retained.businessObject;
    const before = await local.getXML(), count = local.commandStack.size();
    up.get('modeling').removeElements([ get(middle.id) ]);
    local.delete(local.getElement(middle.id));
    assert.equal(local.commandStack.size(), count + 1);
    assert.equal(local.getElement(middle.id), null);
    assert.equal(local.getElement(outgoing.id), null);
    const flow = local.getElement(incoming.id);
    assert.deepEqual(visible(flow), visible(get(incoming.id)));
    if (flow) {
      assert.equal(flow, retained);
      assert.equal(flow.businessObject, original);
      assert.equal(original.targetRef, local.getElement(target.id).businessObject);
      assert.ok(original.targetRef.incoming.includes(original));
      assert.ok(original.sourceRef.outgoing.includes(original));
      assert.deepEqual(flow.di.waypoint.map(({ x, y }) => [ x, y ]), pathOf(flow));
    }
    const result = await verify(local);
    const reopened = await editor(t, Upstream, result);
    assert.deepEqual(visible(reopened.get('elementRegistry').get(incoming.id)), visible(flow));
    await undoRedo(local, before, result, () => {
      assert.equal(local.getElement(incoming.id), retained);
      assert.equal(original.targetRef, local.getElement(middle.id).businessObject);
    });
  });
}


for (const mode of [ 'conditional', 'default' ]) {
  test('deletion retains ' + mode + ' branch, label, association and exact history', async t => {
    const m = await editor(t);
    const source = m.getElement('Task_1');
    const middle = m.addShape('bpmn:Task', { x: 600, y: 120 });
    const target = m.addShape('bpmn:EndEvent', { x: 830, y: 120 });
    const incoming = m.connect(source, middle), outgoing = m.connect(middle, target);
    m.connect(source, m.addShape('bpmn:Task', { x: 640, y: 320 }));
    m.setSequenceFlowType(incoming, mode, 'approved && total < 500');
    m.updateLabel(incoming, 'Approve order');
    const note = m.addShape('bpmn:TextAnnotation', { x: 490, y: 320 });
    const association = m.connect(incoming, note);
    const before = await verify(m), count = m.commandStack.size();
    const di = incoming.di, bo = incoming.businessObject, label = incoming.label;
    const from = middle.businessObject.incoming, to = target.businessObject.incoming;
    const expression = bo.conditionExpression;

    m.delete(middle);
    assert.equal(m.commandStack.size(), count + 1);
    assert.equal(m.getElement(outgoing.id), null);
    assert.equal(incoming.target, target);
    assert.equal(incoming.di, di);
    assert.equal(incoming.label, label);
    assert.equal(association.source, incoming);
    assert.equal(association.businessObject.sourceRef, bo);
    assert.equal(association.waypoints[0].y, 120);
    assert.equal(bo.name, 'Approve order');
    if (mode === 'conditional') {
      assert.equal(bo.conditionExpression, expression);
      assert.equal(expression.body, 'approved && total < 500');
    } else assert.equal(source.businessObject.default, bo);
    assert.deepEqual(to.map(value => value.id), [ incoming.id ]);
    const after = await verify(m);
    const up = await editor(t, Upstream, after);
    assert.equal(up.get('elementRegistry').get(association.id).source.id, incoming.id);
    await undoRedo(m, before, after, () => {
      assert.equal(middle.businessObject.incoming, from);
      assert.equal(target.businessObject.incoming, to);
      assert.equal(from[0], bo);
      assert.equal(to[0], outgoing.businessObject);
    });
  });
}

test('Delete on adjacent selected tasks splices the entire chain in a single undo step', async t => {
  const m = await editor(t), first = m.getElement('Task_1');
  const second = m.addShape('bpmn:Task', { x: 650, y: 120 });
  const target = m.addShape('bpmn:EndEvent', { x: 900, y: 120 });
  const flow = m.connect(m.getElement('StartEvent_1'), first);
  m.connect(first, second);
  m.connect(second, target);
  const before = await verify(m), count = m.commandStack.size();
  m.select([ first.id, second.id ]);
  m.getContainer().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  assert.equal(m.commandStack.size(), count + 1);
  assert.equal(m.getGraph().edges.length, 1);
  assert.equal(flow.target, target);
  assert.equal(flow.businessObject.targetRef, target.businessObject);
  assert.deepEqual(m.getSelection(), []);
  await undoRedo(m, before, await verify(m));
});

test('deleting a legal receive step does not link an event gateway to an invalid successor', async t => {
  const m = await editor(t);
  const gateway = m.addShape('bpmn:EventBasedGateway', { x: 300, y: 320 });
  const receive = m.addShape('bpmn:ReceiveTask', { x: 500, y: 320 });
  const target = m.addShape('bpmn:Task', { x: 800, y: 320 });
  const incoming = m.connect(gateway, receive), outgoing = m.connect(receive, target);
  assert.ok(incoming && outgoing);
  const before = await verify(m);
  m.delete(receive);
  assert.equal(m.getElement(incoming.id), null);
  assert.equal(m.getElement(outgoing.id), null);
  assert.equal(m.getGraph().edges.length, 0);
  assert.equal(target.businessObject.incoming.length, 0);
  await undoRedo(m, before, await verify(m));
});
