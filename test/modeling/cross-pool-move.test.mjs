import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BpmnModdle } from 'bpmn-moddle';
import { setupDOM } from '../helpers/dom.mjs';

assert.equal(createRequire(import.meta.url)('bpmn-js/package.json').version, '18.30.1');
let dom, Local, Reference, fixture, artifact = 0;
before(async () => {
  dom = await setupDOM();
  ({ default: Local } = await dom.loadModule('/lib/Modeler.js'));
  ({ default: Reference } = await dom.loadModule('/node_modules/bpmn-js/lib/Modeler.js'));
  fixture = await readFile('test/fixtures/scenarios/order-payment-delivery.bpmn', 'utf8');
});
after(() => dom.cleanup());

async function open(t, Modeler, xml = fixture) {
  const modeler = new Modeler({ container: dom.createContainer(), fitViewOnInit: false, palette: false });
  t.after(() => modeler.destroy());
  assert.deepEqual((await modeler.importXML(xml)).warnings, []);
  return modeler;
}

const routes = modeler => modeler.getGraph ? modeler.getGraph().edges :
  modeler.get('elementRegistry').getAll().filter(element => element.waypoints);
const key = edge => edge.source.id + '>' + edge.target.id;
const points = route => route.map(({ x, y }) => [ x, y ]);
const topology = (modeler, previous) => routes(modeler).map(edge => [
  key(edge), previous && !previous.has(edge.id) ? 'replacement' : edge.id,
  edge.type, edge.businessObject.$parent.id, edge.businessObject.name
]).sort();

async function verifyExport(t, m, xml, removed) {
  const dir = process.env.BPMN_XML_ARTIFACT_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'cross-pool-' + ++artifact + '.bpmn'), xml);
  }
  const { warnings, elementsById: objects, rootElement } = await new BpmnModdle().fromXML(xml);
  assert.deepEqual(warnings, []);
  const plane = rootElement.diagrams[0].plane;
  for (const edge of removed) {
    assert.equal(m.getElement(edge.id), null);
    assert.equal(objects[edge.id], undefined);
    assert.equal(objects[edge.di.id], undefined);
  }
  for (const edge of routes(m)) {
    const flow = objects[edge.id], sequence = flow.$type === 'bpmn:SequenceFlow';
    assert.equal(edge.businessObject.sourceRef, edge.source.businessObject);
    assert.equal(edge.businessObject.targetRef, edge.target.businessObject);
    assert.equal(flow.sourceRef, objects[edge.source.id]);
    assert.equal(flow.targetRef, objects[edge.target.id]);
    assert.equal(flow.$parent, sequence ? flow.sourceRef.$parent : objects.OrderCollaboration);
    assert.equal((flow.sourceRef.outgoing || []).includes(flow), sequence);
    assert.equal((flow.targetRef.incoming || []).includes(flow), sequence);
    assert.deepEqual(plane.planeElement.filter(di => di.bpmnElement === flow).map(di => di.id), [ edge.di.id ]);
    assert.deepEqual(points(objects[edge.di.id].waypoint), points(edge.waypoints));
  }
  const reopened = await open(t, Reference, xml);
  assert.deepEqual(topology(reopened), topology(m));
  for (const edge of routes(m)) {
    assert.deepEqual(points(reopened.get('elementRegistry').get(edge.id).waypoints), points(edge.waypoints));
  }
}

for (const [ scenario, ids, x, y, destination, replacements ] of [
  [ 'recipient: sequence and message swap in one operation', [ 'ReceiveDelivery' ], 0, 430, 'SellerPool', 2 ],
  [ 'sender: no message from a start event or sequence to one', [ 'SubmitOrder' ], 10, 200, 'SellerPool', 1 ],
  [ 'both endpoints: keep and reparent the shared sequence', [ 'SubmitOrder', 'ReceiveDelivery' ], 0, 430, 'SellerPool', 1 ],
  [ 'same pool: retain all incident IDs', [ 'ReceiveDelivery' ], -100, 0, 'BuyerPool', 0 ],
  [ 'end event: no legal cross-pool replacement', [ 'BuyerEnd' ], 0, 430, 'SellerPool', 0 ]
]) {
  test('move out and back vs bpmn-js: ' + scenario, async t => {
    const m = await open(t, Local), reference = await open(t, Reference);
    const get = id => reference.get('elementRegistry').get(id);
    const referenceHistory = reference.get('commandStack');
    // bpmn-js passes these repaired points to connect(), then independently
    // grid-snaps new middle segments. Compare before that extra grid step.
    const repaired = new Map();
    reference.get('eventBus').on('commandStack.connection.delete.preExecute', ({ context: { connection } }) => {
      repaired.set(key(connection), points(connection.waypoints));
    });
    for (const [ parent, delta ] of [
      [ destination, { x, y } ], [ 'BuyerPool', { x: -x, y: -y } ]
    ]) {
      repaired.clear();
      const original = routes(m).slice(), priorIds = new Set(original.map(e => e.id));
      const refIds = new Set(routes(reference).map(e => e.id));
      const before = await m.getXML(), count = m.commandStack.size(), refBefore = topology(reference);
      reference.get('modeling').moveElements(ids.map(get), delta, get(parent), { autoResize: false });
      const refAfter = topology(reference);
      assert.equal(m.moveShapes(ids.map(m.getElement), delta, m.getElement(parent)), true);
      assert.equal(m.commandStack.size(), count + 1);
      assert.deepEqual(topology(m, priorIds), topology(reference, refIds));
      for (const id of ids) {
        assert.equal(m.getElement(id).parent.id, parent);
        assert.equal(m.getElement(id).businessObject.$parent.id, get(id).businessObject.$parent.id);
      }
      const added = routes(m).filter(e => !priorIds.has(e.id));
      assert.equal(added.length, replacements);
      for (const edge of added) {
        const expected = repaired.get(key(edge));
        assert.ok(expected);
        assert.deepEqual(edge.waypoints.map(({ x, y }) => [ Math.round(x), Math.round(y) ]), expected);
      }
      const after = await m.getXML();
      await verifyExport(t, m, after, original.filter(edge => !m.getElement(edge.id)));
      referenceHistory.undo();
      assert.deepEqual(topology(reference), refBefore);
      referenceHistory.redo();
      assert.deepEqual(topology(reference), refAfter);
      for (let i = 0; i < 3; i++) {
        m.undo();
        assert.equal(await m.getXML(), before);
        for (const edge of original) assert.equal(m.getElement(edge.id), edge);
        m.redo();
        assert.equal(await m.getXML(), after);
        for (const edge of added) assert.equal(m.getElement(edge.id), edge);
      }
    }
  });
}

test('replacing an authored default flow drops its bindings and dependent link, not the note', async t => {
  const m = await open(t, Local);
  const source = m.getElement('SubmitOrder'), target = m.getElement('ReceiveDelivery'), flow = m.getElement('BuyerFlow2');
  m.setSequenceFlowType(flow, 'default');
  assert.equal(source.businessObject.default, flow.businessObject);
  const note = m.addShape('bpmn:TextAnnotation', { x: 700, y: 40 });
  const link = m.connect(flow, note);
  assert.ok(link);
  const before = await m.getXML();
  assert.ok(m.moveShape(target, { x: 0, y: 430 }, m.getElement('SellerPool')));
  assert.equal(source.businessObject.default, undefined);
  assert.equal(m.getElement(link.id), null);
  assert.equal(m.getElement(note.id), note);
  const after = await m.getXML();
  await verifyExport(t, m, after, [ flow, link ]);
  m.undo();
  assert.equal(await m.getXML(), before);
  assert.equal(source.businessObject.default, flow.businessObject);
  assert.equal(m.getElement(link.id).source, flow);
  m.redo();
  assert.equal(await m.getXML(), after);
});

test('replacement messages belong to the displayed collaboration, even if another is listed first', async t => {
  const xml = fixture.replace('<bpmn:collaboration id="OrderCollaboration">', '<bpmn:collaboration id="Other"/><bpmn:collaboration id="OrderCollaboration">');
  const m = await open(t, Local, xml);
  const before = await m.getXML();
  assert.ok(m.moveShape(m.getElement('ReceiveDelivery'), { x: 0, y: 430 }, m.getElement('SellerPool')));
  const after = await m.getXML();
  await verifyExport(t, m, after, []);
  const edge = routes(m).find(edge => key(edge) === 'SubmitOrder>ReceiveDelivery');
  assert.equal(edge.businessObject.$parent.id, 'OrderCollaboration');
  m.undo();
  assert.equal(await m.getXML(), before);
  m.redo();
  assert.equal(await m.getXML(), after);
});

test('a refused replacement rolls back the whole move, including earlier replacements', async t => {
  // Zero-offset reparenting still changes both roles, without a geometry
  // repair that could hide the malformed imported message.
  const xml = fixture.replace('<di:waypoint x="1260" y="75" />', '<di:waypoint x="1210" y="470" />');
  const m = await open(t, Local, xml);
  const before = await m.getXML(), edges = routes(m).slice(), target = m.getElement('ReceiveDelivery');
  assert.equal(m.moveShape(target, { x: 0, y: 0 }, m.getElement('SellerPool')), false);
  assert.equal(await m.getXML(), before);
  assert.equal(m.commandStack.size(), 0);
  assert.equal(target.parent.id, 'BuyerPool');
  for (const edge of edges) assert.equal(m.getElement(edge.id), edge);
});
