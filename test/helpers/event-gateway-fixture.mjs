export function eventGatewayFixture(flows, { boundary = false, inactive = false } = {}) {
  const bounds = {
    G: [ 180, 180, 50, 50 ], H: [ 180, 315, 50, 50 ], A: [ 155, 435, 100, 80 ], B: [ 155, 595, 100, 80 ],
    R: [ 555, 165, 100, 80 ], T: [ 587, 457, 36, 36 ], Done: [ 887, 187, 36, 36 ],
    ...(boundary && { Timeout: [ 587, 227, 36, 36 ] })
  };
  const edges = [...flows, [ 'Finish', 'R', 'Done' ], ...(boundary ? [[ 'Expire', 'Timeout', 'Done' ]] : [])];
  const shape = ([ id, [ x, y, width, height ] ]) =>
    `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"${id === 'H' ? ' isMarkerVisible="true"' : ''}><dc:Bounds x="${x}" y="${y}" width="${width}" height="${height}"/></bpmndi:BPMNShape>`;
  const edge = ([ id, source, target ]) => {
    const [ x, y, w, h ] = bounds[source], [ tx, ty, , th ] = bounds[target];
    return `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}"><di:waypoint x="${x+w}" y="${y+h/2}"/><di:waypoint x="${tx}" y="${ty+th/2}"/></bpmndi:BPMNEdge>`;
  };
  const shown = id => !inactive || !id.startsWith('Hidden');
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="Definitions" targetNamespace="urn:event-gateway">
  <bpmn:process id="Process">
    <bpmn:eventBasedGateway id="G"/><bpmn:exclusiveGateway id="H"/>
    <bpmn:task id="A"/><bpmn:task id="B"/><bpmn:receiveTask id="R"/>
    <bpmn:intermediateCatchEvent id="T"><bpmn:timerEventDefinition id="Delay"/></bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="Done"/>
    ${boundary ? '<bpmn:boundaryEvent id="Timeout" attachedToRef="R" cancelActivity="false"><bpmn:timerEventDefinition id="TimeoutDef"/></bpmn:boundaryEvent>' : ''}
    ${edges.map(([id, source, target]) => `<bpmn:sequenceFlow id="${id}" sourceRef="${source}" targetRef="${target}"/>`).join('')}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram"><bpmndi:BPMNPlane id="Plane" bpmnElement="Process">
    ${Object.entries(bounds).map(shape).join('')}
    ${edges.filter(([id]) => shown(id)).map(edge).join('')}
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}
