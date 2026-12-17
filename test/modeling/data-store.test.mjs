import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BpmnModdle } from 'bpmn-moddle';
import { setupDOM } from '../helpers/dom.mjs';

let dom, Local, Upstream, artifact = 0;
before(async () => {
  dom = await setupDOM();
  ({ default: Local } = await dom.loadModule('/lib/Modeler.js'));
  ({ default: Upstream } = await dom.loadModule('/node_modules/bpmn-js/lib/Modeler.js'));
});
after(() => dom.cleanup());

function fixture({ external = false, unrelated = false } = {}) {
  const bounds = (id, x, y, width, height) => `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="${x}" y="${y}" width="${width}" height="${height}"/></bpmndi:BPMNShape>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" id="D" targetNamespace="urn:store">
  ${unrelated ? '<bpmn:process id="Other"/><bpmn:collaboration id="Hidden"><bpmn:participant id="OtherPool" processRef="Other"/></bpmn:collaboration>' : ''}
  <bpmn:process id="First"><bpmn:task id="Reader"/></bpmn:process>
  <bpmn:process id="Second">
    <bpmn:dataStoreReference id="Archive" name="Customer records" dataStoreRef="Warehouse"/>
  </bpmn:process>
  <bpmn:dataStore id="Warehouse" name="Warehouse"/>
  <bpmn:collaboration id="Collab">
    <bpmn:participant id="A" processRef="First"/>
    <bpmn:participant id="B" processRef="Second"/>
    <bpmn:textAnnotation id="Legend"><bpmn:text>External storage</bpmn:text></bpmn:textAnnotation>
  </bpmn:collaboration>
  <bpmndi:BPMNDiagram id="Diagram"><bpmndi:BPMNPlane id="Plane" bpmnElement="Collab">
    ${bounds('A',100,100,600,200)}${bounds('Reader',300,160,100,80)}
    ${bounds('B',100,400,600,200)}${bounds('Archive',external ? 810 : 410,450,50,50)}
    ${bounds('Legend',850,170,120,40)}
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

async function editor(t, Modeler = Local, xml = fixture()) {
  const m = new Modeler({ container: dom.createContainer(), fitViewOnInit: false, palette: false, snap: false });
  t.after(() => m.destroy());
  assert.deepEqual((await m.importXML(xml)).warnings, []);
  return m;
}
async function checkedXML(m) {
  const xml = await m.getXML();
  const parsed = await new BpmnModdle().fromXML(xml);
  assert.deepEqual(parsed.warnings, []);
  if (process.env.BPMN_XML_ARTIFACT_DIR) {
    await mkdir(process.env.BPMN_XML_ARTIFACT_DIR, { recursive: true });
    await writeFile(path.join(process.env.BPMN_XML_ARTIFACT_DIR, `data-store-${++artifact}.bpmn`), xml);
  }
  return xml;
}
async function apply(m, fn) {
  const before = await checkedXML(m), count = m.commandStack.size();
  fn();
  assert.equal(m.commandStack.size(), count + 1);
  const after = await checkedXML(m);
  for (let i = 0; i < 3; i++) {
    assert.equal(m.undo(), true);
    assert.equal(await m.getXML(), before);
    assert.equal(m.redo(), true);
    assert.equal(await m.getXML(), after);
  }
  return after;
}
const owner = shape => [ shape.parent.id, shape.businessObject.$parent.id ];

test('moving a store out of the second participant keeps its process, like bpmn-js', async t => {
  const m = await editor(t), up = await editor(t, Upstream);
  const get = id => up.get('elementRegistry').get(id);
  const store = m.getElement('Archive'), root = m.getGraph().roots[0];
  const delta = { x: 400, y: 0 };
  up.get('modeling').moveElements([ get('Archive') ], delta, up.get('canvas').getRootElement());
  const xml = await apply(m, () => m.moveShape(store, delta, root));
  assert.deepEqual(owner(store), owner(get('Archive')));
  assert.deepEqual(owner(store), [ 'Collab', 'Second' ]);
  const reopened = await editor(t, Local, xml);
  assert.deepEqual(owner(reopened.getElement('Archive')), owner(store));
  assert.ok(reopened.getGraph().roots[0].children.includes(reopened.getElement('Archive')));
  assert.ok(!reopened.getElement('B').children.includes(reopened.getElement('Archive')));
});

test('new external stores use a visible participant in the active collaboration', async t => {
  const m = await editor(t, Local, fixture({ unrelated: true }));
  const root = m.getGraph().roots[0];
  let store;
  const xml = await apply(m, () => { store = m.addShape('bpmn:DataStoreReference', { x: 850, y: 650 }, { parent: root }); });
  assert.deepEqual(owner(store), [ 'Collab', 'First' ]);
  const reopened = await editor(t, Upstream, xml);
  assert.deepEqual(owner(reopened.get('elementRegistry').get(store.id)), owner(store));
});

test('removing the owner pool rehomes the external store and preserves external data edges', async t => {
  const xml = fixture({ external: true }), m = await editor(t, Local, xml), up = await editor(t, Upstream, xml);
  const store = m.getElement('Archive'), pool = m.getElement('B'), reader = m.getElement('Reader');
  const edge = m.connect(store, reader), dataStore = store.businessObject.dataStoreRef;
  const get = id => up.get('elementRegistry').get(id);
  up.get('modeling').removeShape(get('B'));
  const edited = await apply(m, () => m.delete(pool));
  assert.equal(m.getElement('Archive'), store);
  assert.deepEqual(owner(store), owner(get('Archive')));
  assert.deepEqual(owner(store), [ 'Collab', 'First' ]);
  assert.equal(store.businessObject.dataStoreRef, dataStore);
  assert.equal(m.getElement(edge.id), edge);
  assert.equal(edge.businessObject.sourceRef[0], store.businessObject);
  const reopened = await editor(t, Upstream, edited);
  assert.deepEqual(owner(reopened.get('elementRegistry').get('Archive')), owner(store));
  assert.equal(reopened.get('elementRegistry').get(edge.id).source.id, 'Archive');
});

test('last pool removal leaves a usable standalone process with the store and document annotations', async t => {
  const initial = fixture({ external: true }), m = await editor(t, Local, initial), up = await editor(t, Upstream, initial);
  const store = m.getElement('Archive'), legend = m.getElement('Legend');
  for (const id of [ 'A', 'B' ]) {
    up.get('modeling').removeShape(up.get('elementRegistry').get(id));
    await apply(m, () => m.delete(m.getElement(id)));
  }
  const root = m.getGraph().roots[0];
  assert.equal(root.type, up.get('canvas').getRootElement().type);
  assert.equal(root.type, 'bpmn:Process');
  assert.equal(m.getElement('Archive'), store);
  assert.equal(store.businessObject.$parent, root.businessObject);
  assert.equal(legend.businessObject.$parent, root.businessObject);
  assert.equal(m.getGraph().diagram.plane.bpmnElement, root.businessObject);
  const xml = await checkedXML(m);
  const reopened = await editor(t, Upstream, xml);
  assert.ok(reopened.get('elementRegistry').get('Archive'));
  assert.ok(reopened.get('elementRegistry').get('Legend'));
  assert.ok(m.addShape('bpmn:Task', { x: 450, y: 350 }));
});

test('moving an indirect store from a subprocess to the canvas uses the ancestor pool', async t => {
  const m = await editor(t), pool = m.getElement('B'), root = m.getGraph().roots[0];
  const sub = m.addShape('bpmn:SubProcess', { x: 450, y: 480 }, { parent: pool, width: 200, height: 120 });
  const store = m.getElement('Archive');
  await apply(m, () => m.moveShape(store, { x: 10, y: 0 }, sub));
  assert.equal(store.businessObject.$parent, sub.businessObject);
  await apply(m, () => m.moveShape(store, { x: 395, y: 0 }, root));
  assert.deepEqual(owner(store), [ 'Collab', 'Second' ]);
  await apply(m, () => m.delete(sub));
  assert.deepEqual(owner(store), [ 'Collab', 'Second' ]);
  assert.ok(m.getElement('Archive'));
});

test('moving stores into a lane does not add an invalid flowNodeRef', async t => {
  const m = await editor(t, Local, fixture({ external: true }));
  const store = m.getElement('Archive'), pool = m.getElement('A');
  const lanes = m.splitLane(pool, 2);
  await apply(m, () => m.moveShape(store, { x: -300, y: -310 }, lanes[0]));
  assert.equal(store.businessObject.$parent, pool.businessObject.processRef);
  assert.equal((lanes[0].businessObject.flowNodeRef || []).includes(store.businessObject), false);
});

test('a black-box peer is not a valid process owner; refuse destructive orphaning', async t => {
  const xml = fixture({ external: true }).replace('id="A" processRef="First"', 'id="A"');
  const m = await editor(t, Local, xml), before = await checkedXML(m);
  assert.equal(m.delete(m.getElement('B')), false);
  assert.equal(await m.getXML(), before);
  assert.equal(m.canUndo(), false);
  assert.ok(m.getElement('Archive'));
});

test('pool conversion retains an external store by transferring it before contents cleanup', async t => {
  const m = await editor(t, Local, fixture({ external: true })), pool = m.getElement('B');
  const store = m.getElement('Archive');
  const edited = await apply(m, () => m.replace(pool, { type: 'bpmn:Participant', isExpanded: false }, {}, { removeContents: true }));
  assert.equal(m.getElement('Archive'), store);
  assert.deepEqual(owner(store), [ 'Collab', 'First' ]);
  assert.equal(pool.businessObject.processRef, undefined);
  const reopened = await editor(t, Upstream, edited);
  assert.deepEqual(owner(reopened.get('elementRegistry').get('Archive')), owner(store));
});
