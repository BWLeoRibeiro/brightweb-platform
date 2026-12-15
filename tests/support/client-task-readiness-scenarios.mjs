import assert from 'node:assert/strict';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { ClientProjectTasks } from '../../packages/module-projects/src/ui/client/client-project-tasks.tsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
const baseline = { id: 'task', projectId: 'project', clientTitle: 'Confirm details', clientInstructions: 'Check the details.', workflow: 'open', revision: 1, publicationGeneration: 1, response: null, reviewFeedback: null, submissionSequence: null };

async function mount({ response = '', deny = false } = {}) {
  let task = { ...baseline };
  const requests = [];
  globalThis.fetch = async (_path, init = {}) => {
    if (init.method === 'POST') {
      const request = JSON.parse(init.body);
      requests.push(request);
      if (deny) return Response.json({}, { status: 403 });
      task = { ...task, workflow: 'submitted', revision: 2, submissionSequence: 1, response: request.input.response };
    }
    return Response.json({ data: init.method === 'POST' ? task : [task] });
  };
  let tree;
  await act(async () => { tree = create(React.createElement(ClientProjectTasks, { projectId: 'project' })); });
  const textarea = () => tree.root.findByType('textarea');
  if (response) await act(async () => textarea().props.onChange({ target: { value: response } }));
  const submit = () => tree.root.findAll(n => n.type === 'Button' && n.props.type === 'submit')[0];
  return { tree, requests, textarea, submit };
}

for (const response of ['', 'Confirmed with a written answer']) {
  const ui = await mount({ response });
  assert.notEqual(ui.textarea().props.required, true);
  assert.equal(ui.submit().props.disabled, false, 'readiness does not require a written answer');
  assert.equal(ui.submit().props.children, 'Marcar como pronta e enviar para revisão');
  await act(async () => ui.tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].action, 'submit');
  assert.deepEqual(ui.requests[0].input, { response });
  assert.equal(ui.tree.root.findAllByType('textarea').length, 0, 'sent readiness is read-only until staff returns it');
  const rendered = JSON.stringify(ui.tree.toJSON());
  assert(rendered.includes('Pronta · A aguardar revisão'));
  assert(rendered.includes(response || 'Sem resposta escrita.'));
  await act(async () => ui.tree.unmount());
}

{
  const ui = await mount({ deny: true });
  await act(async () => ui.tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.tree.root.findAllByType('textarea').length, 0, 'denial clears response controls');
  assert(JSON.stringify(ui.tree.toJSON()).includes('As tarefas deste projeto já não estão disponíveis.'));
  await act(async () => ui.tree.unmount());
}
console.log('PASS member readiness with/without an answer, read-only submission, and access denial');
