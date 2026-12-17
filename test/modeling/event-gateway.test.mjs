import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BpmnModdle } from 'bpmn-moddle';
import { eventGatewayFixture as fixture } from '../helpers/event-gateway-fixture.mjs';
import { setupDOM } from '../helpers/dom.mjs';

const require = createRequire(import.meta.url);
assert.equal(require('bpmn-js/package.json').version, '18.30.1');
let dom, Local, Upstream, artifact = 0;
before(async () => {
  dom = await setupDOM();
  ({ default: Local } = await dom.loadModule('/lib/Modeler.js'));
  ({ default: Upstream } = await dom.loadModule('/node_modules/bpmn-js/lib/Modeler.js'));
});
after(() => dom.cleanup());

async function editor(xml, upstream) {
  const m = new (upstream ? Upstream : Local)({ container: dom.createContainer(), fitViewOnInit: false });
  assert.deepEqual((await m.importXML(xml)).warnings, []);
  const get = id => upstream ? m.get('elementRegistry').get(id) : m.getElement(id);
  const api = upstream ? m.get('modeling') : m;
  const read = async () => upstream ? (await m.saveXML({ format: true })).xml : m.getXML();
  return {
    m, get, read,
    connect: (from, to) => api.connect(get(from), get(to)),
    replace: id => upstream ? m.get('bpmnReplace').replaceElement(get(id), { type: 'bpmn:EventBasedGateway' }) : m.replace(get(id), 'bpmn:EventBasedGateway'),
    reconnect: (id, side, to) => {
      const node = get(to);
      if (!upstream) return m.reconnect(get(id), side, node);
      api[side === 'source' ? 'reconnectStart' : 'reconnectEnd'](get(id), node, { x: node.x + (side === 'source' ? node.width : 0), y: node.y + node.height / 2 });
      return get(id);
    }
  };
}

async function changed(context, apply) {
  const { m, read } = context;
  const before = await read();
  assert.ok(apply(context));
  const after = await read();
  assert.notEqual(after, before);
  if (m.commandStack) {
    assert.equal(m.commandStack.size(), 1);
    for (let n = 0; n < 3; n++) {
      assert.ok(m.undo());
      assert.equal(await read(), before, 'Undo restores original XML, DI order and metadata');
      assert.ok(m.redo());
      assert.equal(await read(), after, 'Redo restores the exact complete edit');
    }
    if (process.env.BPMN_XML_ARTIFACT_DIR) {
      await mkdir(process.env.BPMN_XML_ARTIFACT_DIR, { recursive: true });
      await writeFile(join(process.env.BPMN_XML_ARTIFACT_DIR, `event-gateway-${++artifact}.bpmn`), after);
    }
  }
  const parsed = await new BpmnModdle().fromXML(after);
  assert.deepEqual(parsed.warnings, []);
  return parsed;
}

function state({ rootElement, elementsById }) {
  const nodes = rootElement.rootElements[0].flowElements;
  const edges = nodes.filter(node => node.$type === 'bpmn:SequenceFlow');
  const drawings = rootElement.diagrams[0].plane.planeElement;
  for (const bo of nodes) {
    assert.equal(drawings.filter(di => di.bpmnElement === bo).length, 1, `one DI for ${bo.id}`);
    if (bo.$type === 'bpmn:SequenceFlow') {
      assert.ok(bo.sourceRef && bo.targetRef && nodes.includes(bo.sourceRef) && nodes.includes(bo.targetRef));
      assert.ok(drawings.find(di => di.bpmnElement === bo).waypoint.length >= 2);
    }
  }
  return {
    flows: edges.map(edge => edge.sourceRef.id + '>' + edge.targetRef.id).sort(),
    ids: edges.map(edge => [ 'Old', 'First', 'Last', 'Spare', 'Finish', 'Expire', 'Timer' ].includes(edge.id) ? edge.id : 'created').sort(),
    boundary: elementsById.Timeout?.attachedToRef?.id, gateway: elementsById.H.$type
  };
}

const cases = [
  [ 'gateway takes over a ReceiveTask including its non-interrupting timer and timeout path',
    [ [ 'Old', 'A', 'R' ], [ 'Spare', 'B', 'R' ] ], true, c => c.connect('G', 'R') ],
  [ 'gateway takes over a timer while leaving another target alone',
    [ [ 'Old', 'A', 'T' ], [ 'Spare', 'A', 'R' ] ], true, c => c.connect('G', 'T') ],
  [ 'ordinary source supersedes the incoming event-based branch only',
    [ [ 'Old', 'G', 'T' ], [ 'Spare', 'B', 'T' ] ], false, c => c.connect('A', 'T') ],
  [ 'repeated gateway connection replaces its prior edge',
    [ [ 'Old', 'G', 'R' ] ], false, c => c.connect('G', 'R') ],
  [ 'multiple ordinary sources remain legal',
    [ [ 'Old', 'B', 'R' ] ], true, c => c.connect('A', 'R') ],
  [ 'replacing a gateway resolves multiple targets and keeps the last duplicate',
    [ [ 'Old', 'A', 'R' ], [ 'First', 'H', 'R' ], [ 'Last', 'H', 'R' ], [ 'Spare', 'A', 'T' ], [ 'Timer', 'H', 'T' ] ], true, c => c.replace('H') ],
  [ 'deleting a timer after the gateway rejoins the receiver and removes its boundary',
    [ [ 'First', 'G', 'T' ], [ 'Last', 'T', 'R' ] ], true, c => {
      if (c.m.commandStack) c.m.delete(c.get('T'));
      else c.m.get('modeling').removeShape(c.get('T'));
      return c.get('First');
    } ],
  [ 'reconnecting from another gateway removes the boundary but preserves existing incoming flows',
    [ [ 'Old', 'A', 'R' ], [ 'First', 'H', 'R' ] ], true, c => c.reconnect('First', 'source', 'G') ],
  [ 'retargeting an event gateway removes the new target boundary',
    [ [ 'Old', 'A', 'R' ], [ 'First', 'G', 'T' ] ], true, c => c.reconnect('First', 'target', 'R') ],
  [ 'reconnecting from a task does not invoke the upstream gateway-to-gateway hook',
    [ [ 'Old', 'A', 'R' ], [ 'First', 'B', 'R' ] ], true, c => c.reconnect('First', 'source', 'G') ],
  [ 'reconnecting a task does not behave like creating a new branch',
    [ [ 'Old', 'G', 'R' ], [ 'First', 'A', 'T' ] ], false, c => c.reconnect('First', 'target', 'R') ]
];
for (const [ title, flows, boundary, apply ] of cases) {
  test(`event gateway vs bpmn-js 18.30.1: ${title}`, async () => {
    const xml = fixture(flows, { boundary });
    const reference = await editor(xml, true), local = await editor(xml, false);
    try {
      const expected = state(await changed(reference, apply));
      const actual = await changed(local, apply);
      assert.deepEqual(state(actual), expected);
      for (const flow of actual.rootElement.rootElements[0].flowElements.filter(node => node.$type === 'bpmn:SequenceFlow')) {
        assert.ok(flow.sourceRef.outgoing.includes(flow));
        assert.ok(flow.targetRef.incoming.includes(flow));
        assert.equal(local.get(flow.id).target.id, flow.targetRef.id);
      }
      assert.equal(!!local.get('Timeout'), !!expected.boundary);
      const reopened = await editor(await local.read(), true);
      try { assert.deepEqual(state(await new BpmnModdle().fromXML(await reopened.read())), expected); }
      finally { reopened.m.destroy(); }
    } finally { local.m.destroy(); reference.m.destroy(); }
  });
}

test('imported and newly wired receive tasks reject boundary creation until their gateway edge is deleted', async () => {
  for (const imported of [ false, true ]) {
    const c = await editor(fixture(imported ? [ [ 'Old', 'G', 'R' ] ] : []), false);
    const { get, m, read } = c;
    try {
      const receiver = get('R'), edge = imported ? get('Old') : c.connect('G', 'R');
      const point = { x: receiver.x + receiver.width / 2, y: receiver.y + receiver.height };
      const menu = () => m.getContainer().querySelector('button[title="Attach boundary event"]');
      const add = () => m.addShape('bpmn:BoundaryEvent', point, { host: receiver });
      m.select('R');
      const before = await read(), size = m.commandStack.size();
      assert.equal(menu(), null);
      assert.equal(add(), null);
      assert.equal(m.attachBoundary(get('T'), receiver, point), null);
      assert.equal(await read(), before);
      assert.equal(m.commandStack.size(), size);
      m.delete(edge);
      assert.ok(menu());
      assert.ok(add());
      assert.ok(m.undo() && m.undo());
      assert.equal(await read(), before);
      assert.equal(menu(), null);
    } finally { m.destroy(); }
  }
});

test('a failed route creates no cleanup, even on a target with both incoming and attached events', async () => {
  const c = await editor(fixture([ [ 'Old', 'A', 'R' ] ], { boundary: true }), false);
  try {
    const before = await c.read();
    assert.equal(c.m.connect(c.get('G'), c.get('R'), { waypoints: [] }), null);
    assert.equal(c.m.reconnect(c.get('Old'), 'source', c.get('G'), []), null);
    assert.equal(c.m.canUndo(), false);
    assert.equal(await c.read(), before);
  } finally { c.m.destroy(); }
});

test('invisible conflicts and associations disappear across planes while unrelated metadata and branches survive', async () => {
  const xml = fixture([ [ 'HiddenOld', 'A', 'T' ], [ 'HiddenKeep', 'B', 'R' ] ], { inactive: true })
    .replace('<bpmn:task id="A"/>', '<bpmn:task id="A" default="HiddenOld"/>')
    .replace('</bpmn:process>', `
      <bpmn:textAnnotation id="Note"><bpmn:text>Keep this note</bpmn:text></bpmn:textAnnotation>
      <bpmn:association id="Linked" sourceRef="HiddenOld" targetRef="Note"/>
      <bpmn:association id="Unrelated" sourceRef="HiddenKeep" targetRef="Note"/>
    </bpmn:process>`)
    .replace('</bpmn:definitions>', `
      <bpmndi:BPMNDiagram id="Secondary"><bpmndi:BPMNPlane id="OtherPlane" bpmnElement="Process">
        <bpmndi:BPMNEdge id="OldDI" bpmnElement="HiddenOld"><di:waypoint x="255" y="475"/><di:waypoint x="587" y="475"/></bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge id="KeepDI" bpmnElement="HiddenKeep"><di:waypoint x="255" y="635"/><di:waypoint x="555" y="205"/></bpmndi:BPMNEdge>
      </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
      <bpmn:relationship id="OldAudit" type="audit"><bpmn:source>HiddenOld</bpmn:source><bpmn:target>T</bpmn:target></bpmn:relationship>
      <bpmn:relationship id="KeepAudit" type="audit"><bpmn:source>HiddenKeep</bpmn:source><bpmn:target>R</bpmn:target></bpmn:relationship>
    </bpmn:definitions>`);
  const c = await editor(xml, false);
  try {
    assert.equal(c.get('HiddenOld'), null);
    const { elementsById: ids } = await changed(c, e => e.connect('G', 'T'));
    for (const id of [ 'HiddenOld', 'Linked', 'OldDI', 'OldAudit' ]) assert.equal(ids[id], undefined);
    assert.equal(ids.A.default, undefined);
    assert.equal(ids.Note.text, 'Keep this note');
    assert.equal(ids.Unrelated.sourceRef, ids.HiddenKeep);
    assert.equal(ids.KeepDI.bpmnElement, ids.HiddenKeep);
    assert.equal(ids.KeepAudit.source[0], ids.HiddenKeep);
    assert.equal(ids.HiddenKeep.targetRef, ids.R);
  } finally { c.m.destroy(); }
});
