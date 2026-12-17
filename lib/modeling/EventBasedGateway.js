/**
 * The renderer has flat graph edges, not diagram-js shape.incoming. Prefer
 * semantic sourceRef/targetRef, including imports without a drawn BPMNEdge.
 * Also accept diagram-js style hosts for the public rule/catalogue helpers.
 */
export function isEventGatewayReceiver(host) {
  const bo = host?.businessObject || host;
  if (!bo?.$instanceOf?.('bpmn:ReceiveTask')) return false;
  const fromGateway = edge => {
    const source = edge.source || edge.sourceRef;
    return (source?.businessObject || source)?.$instanceOf?.('bpmn:EventBasedGateway');
  };
  return !!(host.incoming?.some(fromGateway) || bo.incoming?.some(fromGateway) ||
    bo.$parent?.flowElements?.some(flow => flow.$type === 'bpmn:SequenceFlow' && flow.targetRef === bo && fromGateway(flow)));
}

/**
 * EventBasedGatewayBehavior and BoundaryEventBehavior in bpmn-js 18.30.1
 * have different command triggers. In particular a same-type reconnect is
 * not a new sequence flow, so it must not erase another incoming branch.
 * Select by object identity in the affected scope, not by diagram geometry.
 */
export function eventGatewayRemovals({ created, replaced, reconnected, oldSource }) {
  const removals = new Set();
  const source = replaced || (created || reconnected).sourceRef;
  const gateway = source.$type === 'bpmn:EventBasedGateway';
  const elements = source.$parent?.flowElements || [];
  const winners = new Map();
  const boundaryHosts = new Set();

  if (created) {
    winners.set(created.targetRef, created);
    if (gateway) boundaryHosts.add(created.targetRef);
  } else if (gateway) {
    for (const flow of elements) {
      if (flow.$type !== 'bpmn:SequenceFlow' || flow.sourceRef !== source) continue;
      // Replacement retains the last parallel sequence to each target.
      if (replaced) winners.set(flow.targetRef, flow);
      if (oldSource.$instanceOf('bpmn:Gateway')) boundaryHosts.add(flow.targetRef);
    }
  }

  for (const element of elements) {
    if (element.$type === 'bpmn:SequenceFlow') {
      const winner = winners.get(element.targetRef);
      if (winner && element !== winner && (gateway || element.sourceRef?.$type === 'bpmn:EventBasedGateway')) {
        removals.add(element);
      }
    } else if (element.$type === 'bpmn:BoundaryEvent' && element.attachedToRef?.$type === 'bpmn:ReceiveTask' &&
        boundaryHosts.has(element.attachedToRef)) {
      removals.add(element);
    }
  }
  return removals;
}
