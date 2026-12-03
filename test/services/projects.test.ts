/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, vi } from 'vitest';
import { listProjects, getProject, createProject, updateProject } from '../../src/services/projects.js';
import { isErrorResponse } from '../../src/types/index.js';
import { fakeSleep, pacedWrites, scriptedFetch, testDeps, timedFetch } from '../fixtures/fake-fetch.js';

const PID = '7f3a9c1e-0000-4000-8000-000000000000';
const PROJECT = {
  id: PID,
  name: 'Fleet tracker',
  description: 'Driver app',
  origins: ['https://fleet.example.com'],
  allowEmptyOrigin: true,
  hasOfflineMapsKey: false,
};

/** The answer to a list read in an account with no project. */
const NONE = { status: 200, body: { projects: [] } };

describe('projects service', () => {
  it('lists projects and copes with a missing array', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: { projects: [PROJECT] } },
      { status: 200, body: {} },
    ]);
    const r = await listProjects({ ...testDeps(), fetchImpl });
    expect(calls[0].url).toMatch(/\/projects$/);
    expect(!isErrorResponse(r) && r.total).toBe(1);
    // An answer without the list is an error, not an account with no projects.
    const noList = await listProjects({ ...testDeps(), fetchImpl });
    expect(isErrorResponse(noList) && noList.error).toBe(
      'Could not list projects: The project list answer holds no list of projects'
    );
    expect(isErrorResponse(noList) && noList.code).toBe('non_json');
  });

  it('gets one project and wraps a 404', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: PROJECT },
      { status: 404, body: { code: 'project_not_found', message: 'x' } },
    ]);
    expect(await getProject(PID, { ...testDeps(), fetchImpl })).toEqual(PROJECT);
    expect(calls[0].url).toMatch(new RegExp(`/projects/${PID}$`));
    const r = await getProject(PID, { ...testDeps(), fetchImpl });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not read the project: No such project/);
  });

  it('creates with only the given fields, after reading the projects that have the name', async () => {
    const { fetchImpl, calls } = scriptedFetch([NONE, { status: 201, body: PROJECT }]);
    const r = await createProject({ name: 'Fleet tracker', origins: [] }, { ...testDeps(), fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(calls[1].body).toEqual({ name: 'Fleet tracker', origins: [] });
    expect(!isErrorResponse(r) && r.project.id).toBe(PID);
  });

  it('sends every optional field when given', async () => {
    const { fetchImpl, calls } = scriptedFetch([NONE, { status: 201, body: PROJECT }]);
    await createProject(
      { name: 'Fleet tracker', description: 'd', origins: ['*.a.com'], allowEmptyOrigin: false, offlineMapsKey: 'k1' },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[1].body).toEqual({
      name: 'Fleet tracker',
      description: 'd',
      origins: ['*.a.com'],
      allowEmptyOrigin: false,
      offlineMapsKey: 'k1',
    });
  });

  it('creates all the same when the list cannot be read before the request', async () => {
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    const { fetchImpl, calls } = scriptedFetch([broken, broken, { status: 201, body: PROJECT }]);
    const r = await createProject({ name: 'Fleet tracker' }, { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'POST']);
    expect(!isErrorResponse(r) && r.project.id).toBe(PID);
  });

  it('ends within one call budget: no create is sent late, and no look is made with no time left', async () => {
    /** A fetch whose answers take the given times on a clock of its own. */
    const timed = (answers: Parameters<typeof scriptedFetch>[0], took: number[]) => {
      const clock = { t: 5_000_000 };
      const { fetchImpl, calls } = scriptedFetch(answers);
      const slow = ((...args: Parameters<typeof fetch>) => {
        clock.t += took.shift() ?? 0;
        return fetchImpl(...args);
      }) as typeof fetch;
      return { calls, deps: { ...testDeps(), fetchImpl: slow, sleep: fakeSleep().sleep, now: () => clock.t } };
    };
    const lost = { status: 0, throws: new TypeError('fetch failed') };

    // The list read before the create takes 48 s: the create is not sent with 2 s to go.
    const late = timed([NONE, { status: 201, body: PROJECT }], [48_000]);
    const notSent = await createProject({ name: 'Fleet tracker' }, late.deps);
    expect(late.calls.map((c) => c.method)).toEqual(['GET']);
    if (!isErrorResponse(notSent)) throw new Error('expected an error');
    expect(notSent.error).toMatch(/^Could not create the project: The request was not sent: /);
    expect(notSent.sent).toBe(false);

    // The create's answer is lost after 48 s: 1 s is left, too little for the list.
    const used = timed([NONE, lost, NONE], [1_000, 48_000]);
    const res = await createProject({ name: 'Fleet tracker' }, used.deps);
    expect(used.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    const said = isErrorResponse(res) ? res.error : '';
    expect(said).toMatch(/^It is not known whether the project was created\./);
    expect(said).toContain('the check that followed (it was not sent: this tool call had no time left for it).');
    expect(said).not.toContain('It changed nothing');
    expect(said).toContain('Call list_projects and look for the name before calling create_project again.');
  });

  it('keeps time to look for the project when the answer to a create sent late is lost', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    try {
      // Writes are paced 20 s, and the create's answer never comes: it ends on its own timeout.
      const { fetchImpl, calls } = timedFetch([
        { ms: 100, status: 200, body: { projects: [] } },
        'hang',
        { ms: 1_000, status: 200, body: { projects: [] } },
      ]);
      const pending = createProject(
        { name: 'Fleet tracker' },
        { ...testDeps(), limiter: pacedWrites(20_000), fetchImpl }
      );
      await vi.runAllTimersAsync();
      const res = await pending;
      // The create's timeout left 10 s, so the list was read and the answer is known.
      expect(calls).toEqual(['GET', 'POST', 'GET']);
      expect(isErrorResponse(res) && res.error).toMatch(/^The project was probably not created:/);
      expect(Date.now() - 5_000_000).toBeLessThanOrEqual(50_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks for the project after the portal's internal error too, which can come after the project was saved", async () => {
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    const scripted = scriptedFetch([NONE, broken, { status: 200, body: { projects: [PROJECT] } }]);
    const res = await createProject(
      { name: 'Fleet tracker' },
      { ...testDeps(), fetchImpl: scripted.fetchImpl, sleep: fakeSleep().sleep }
    );
    expect(scripted.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (isErrorResponse(res)) throw new Error(res.error);
    expect(res.project.id).toBe(PID);
    expect(res.notes[0]).toContain('so it was taken as the created project.');
  });

  it('after a lost answer, adopts a project that was not there before, and says it was probably not created when none is', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const create = (answers: Parameters<typeof scriptedFetch>[0]) =>
      createProject(
        { name: 'Fleet tracker' },
        { ...testDeps(), fetchImpl: scriptedFetch(answers).fetchImpl, sleep: fakeSleep().sleep }
      );

    const adopted = await create([NONE, lost, { status: 200, body: { projects: [PROJECT] } }]);
    if (isErrorResponse(adopted)) throw new Error('expected the project');
    expect(adopted.project.id).toBe(PID);
    expect(adopted.notes[0]).toMatch(
      /^The create request failed with ".*" but a project named "Fleet tracker" that was not in the list before the request now exists, so it was taken as the created project\.$/
    );

    const missing = await create([NONE, lost, NONE]);
    const missingSaid = isErrorResponse(missing) ? missing.error : '';
    expect(missingSaid).toMatch(/^The project was probably not created: the create request failed \(/);
    expect(missingSaid).toContain('call list_projects once more and look for the name before calling create_project');
    expect(missingSaid).not.toContain('safe to call');

    const listFails = await create([NONE, lost, { status: 401, body: { code: 'key_invalid', message: 'x' } }]);
    // The list was not read, so nothing is known: the answer must not say a second create is safe.
    const said = isErrorResponse(listFails) ? listFails.error : '';
    expect(said).toMatch(/^It is not known whether the project was created\./);
    expect(said).toContain('Call list_projects and look for the name before calling create_project again.');
    expect(said).not.toContain('safe to call');
    expect(isErrorResponse(listFails) && listFails.code).toBe('network');

    // A list answer without its array says nothing of the projects: it is not "none has the name".
    for (const first of [NONE, { status: 200, body: {} }]) {
      const noArray = await create([first, lost, { status: 200, body: {} }]);
      const noArraySaid = isErrorResponse(noArray) ? noArray.error : '';
      expect(noArraySaid).toMatch(/^It is not known whether the project was created\./);
      expect(noArraySaid).toContain('the check that followed (The project list answer holds no list of projects).');
    }
    // Nor does such an answer before the create show that a project found afterwards is new.
    const unseen = await create([{ status: 200, body: {} }, lost, { status: 200, body: { projects: [PROJECT] } }]);
    expect(isErrorResponse(unseen) && unseen.error).toContain(
      'the project list could not be read before it (The project list answer holds no list of projects)'
    );
  });

  it('after a lost answer, never returns a project that had the name already as the new one', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const has = { status: 200, body: { projects: [{ ...PROJECT, id: 'other', name: 'Else' }, PROJECT] } };
    // Only a name is sent, so nothing but the earlier list tells the two apart.
    const { fetchImpl, calls } = scriptedFetch([has, lost, has]);
    const res = await createProject({ name: 'Fleet tracker' }, { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.code).toBe('network');
    expect(res.error).toMatch(
      new RegExp(
        `^The project was not created: a project named "Fleet tracker" \\(id ${PID}\\) was already in the account ` +
          'before the request, and project names are unique, so the create was refused; its answer was lost \\('
      )
    );
    expect(res.error).toMatch(/Use that project, or create one with another name\.$/);
  });

  it('after a 2xx it cannot read, never returns a project that had the name already as the new one', async () => {
    // The portal refuses a taken name, so such an answer comes from something in front of it.
    const page = { status: 200, text: '<html>ok</html>' };
    const has = { status: 200, body: { projects: [PROJECT] } };
    const { fetchImpl, calls } = scriptedFetch([has, page, has]);
    const res = await createProject({ name: 'Fleet tracker' }, { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.code).toBe('non_json');
    expect(res.status_code).toBe(200);
    expect(res.error).toBe(
      'No new project can be seen: the create request was answered with HTTP 200, but the answer could not be ' +
        `read, and the project named "Fleet tracker" in the list (id ${PID}) was already in the account before the ` +
        'request, so it is not a new project. Check with list_projects or get_project before calling ' +
        'create_project again.'
    );
    // The answer was a 2xx: nothing says the portal refused it.
    expect(res.error).not.toContain('refused');

    // A project the list did not hold before is still the new one.
    const { fetchImpl: f2 } = scriptedFetch([NONE, page, has]);
    const adopted = await createProject({ name: 'Fleet tracker' }, { ...testDeps(), fetchImpl: f2 });
    expect(!isErrorResponse(adopted) && adopted.project.id).toBe(PID);
  });

  it('writes the name it looks for into the always-printed warning cut short and in plain ASCII', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const lost = { status: 0, throws: new TypeError('fetch failed') };
      const { fetchImpl } = scriptedFetch([NONE, lost, NONE]);
      await createProject({ name: 'Fleet\u202etracker' }, { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep });
      const lines = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes('create_project outcome'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(
        /\[WARN\]: create_project outcome unknown \(network\); checking for "Fleet\\u202etracker"$/
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('after a lost answer, says the outcome is not known when the list could not be read before the request', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    const { fetchImpl } = scriptedFetch([broken, broken, lost, { status: 200, body: { projects: [PROJECT] } }]);
    const res = await createProject(
      { name: 'Fleet tracker', description: 'Driver app' },
      { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
    );
    if (!isErrorResponse(res)) throw new Error('expected an error');
    expect(res.code).toBe('network');
    expect(res.error).toMatch(/^It is not known whether the project was created: the create request failed \(/);
    expect(res.error).toContain('and the project list could not be read before it (');
    expect(res.error).toContain(
      `so the project named "Fleet tracker" that is in the list now (id ${PID}) cannot be told from one that had ` +
        'the name already. Look at it with get_project before using it or calling create_project again.'
    );
  });

  it('after a create the portal accepted, returns the project of that name as the new one, whatever it shows', async () => {
    const unread = { status: 201, text: '' };
    const { fetchImpl: f1, calls } = scriptedFetch([NONE, unread, { status: 200, body: { projects: [PROJECT] } }]);
    const same = await createProject(
      { name: 'Fleet tracker', description: 'Driver app' },
      { ...testDeps(), fetchImpl: f1, sleep: fakeSleep().sleep }
    );
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
    if (isErrorResponse(same)) throw new Error('expected the project');
    expect(same.project.id).toBe(PID);
    expect(same.notes[0]).toBe(
      'The portal accepted the create request (HTTP 201) but its answer could not be read. The project named ' +
        '"Fleet tracker" in the list is the new one, since project names are unique.'
    );

    // Settings that differ do not make it an older project: the create was accepted, and names are unique.
    const { fetchImpl: f2 } = scriptedFetch([NONE, unread, { status: 200, body: { projects: [PROJECT] } }]);
    const other = await createProject(
      { name: 'Fleet tracker', description: 'Another', origins: ['https://other.example.com'] },
      { ...testDeps(), fetchImpl: f2, sleep: fakeSleep().sleep }
    );
    if (isErrorResponse(other)) throw new Error('expected the project');
    expect(other.project.id).toBe(PID);
    expect(other.notes[0]).toMatch(
      /is the new one, since project names are unique\. It shows a different description, origins from what this call sent: check it with get_project\.$/
    );
    expect(other.notes[0]).not.toContain('probably not created');

    // Without the list from before the request, only that answer shows the project is new, and the note says so.
    const broken = { status: 500, body: { code: 'internal_error', message: 'x' } };
    const { fetchImpl: f3 } = scriptedFetch([broken, broken, unread, { status: 200, body: { projects: [PROJECT] } }]);
    const unchecked = await createProject(
      { name: 'Fleet tracker' },
      { ...testDeps(), fetchImpl: f3, sleep: fakeSleep().sleep }
    );
    if (isErrorResponse(unchecked)) throw new Error('expected the project');
    expect(unchecked.project.id).toBe(PID);
    expect(unchecked.notes[0]).toMatch(
      /^The portal accepted the create request \(HTTP 201\) but its answer could not be read\. The project named "Fleet tracker" in the list is the new one, since project names are unique\. The project list could not be read before the request \(/
    );
    expect(unchecked.notes[0]).toMatch(
      /so this rests on that answer alone: if the account already had a project named "Fleet tracker", this is that project, and no new one was made\.$/
    );
  });

  it('after a lost answer, says in a note which settings of the adopted project differ from those sent', async () => {
    const lost = { status: 0, throws: new TypeError('fetch failed') };
    const create = (fetchImpl: typeof fetch) =>
      createProject(
        {
          name: 'Fleet tracker',
          description: 'Driver app',
          // The same origins in another order, one of them twice.
          origins: ['https://fleet.example.com', 'https://b.example.com', 'https://fleet.example.com'],
          allowEmptyOrigin: true,
          offlineMapsKey: 'k1',
        },
        { ...testDeps(), fetchImpl, sleep: fakeSleep().sleep }
      );
    const ours = {
      ...PROJECT,
      origins: ['https://b.example.com', 'https://fleet.example.com'],
      hasOfflineMapsKey: true,
    };

    const { fetchImpl: f1 } = scriptedFetch([NONE, lost, { status: 200, body: { projects: [ours] } }]);
    const adopted = await create(f1);
    expect(!isErrorResponse(adopted) && adopted.project).toEqual(ours);
    expect(!isErrorResponse(adopted) && adopted.notes[0]).toMatch(/so it was taken as the created project\.$/);

    // Every setting differs: it is still the project that was not there before, and the note says what differs.
    const changed = { ...PROJECT, description: 'Other', origins: 'none', allowEmptyOrigin: false };
    const { fetchImpl: f2 } = scriptedFetch([NONE, lost, { status: 200, body: { projects: [changed] } }]);
    const noted = await create(f2);
    if (isErrorResponse(noted)) throw new Error('expected the project');
    expect(noted.notes[0]).toMatch(
      /so it was taken as the created project\. It shows a different description, origins, allowEmptyOrigin, offline maps key from what this call sent: check it with get_project\.$/
    );

    // One setting differs.
    const { fetchImpl: f3 } = scriptedFetch([
      NONE,
      lost,
      { status: 200, body: { projects: [{ ...ours, origins: [] }] } },
    ]);
    const oneOff = await create(f3);
    expect(!isErrorResponse(oneOff) && oneOff.notes[0]).toContain('It shows a different origins from what');
  });

  it('does not treat a definite refusal as ambiguous', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      NONE,
      { status: 409, body: { code: 'name_taken', message: 'x', details: { field: 'name' } } },
    ]);
    const r = await createProject({ name: 'Fleet tracker' }, { ...testDeps(), fetchImpl });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(isErrorResponse(r) && r.code).toBe('name_taken');
  });

  it('updates with only the given fields', async () => {
    const { fetchImpl, calls } = scriptedFetch([
      { status: 200, body: PROJECT },
      { status: 400, body: { code: 'invalid_request', message: 'bad origin', details: { field: 'origins' } } },
    ]);
    await updateProject(
      { projectId: PID, origins: ['https://b.com'], allowEmptyOrigin: true },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].body).toEqual({ origins: ['https://b.com'], allowEmptyOrigin: true });
    const bad = await updateProject(
      { projectId: PID, name: 'New name x', description: 'd', offlineMapsKey: 'k' },
      { ...testDeps(), fetchImpl }
    );
    expect(calls[1].body).toEqual({ name: 'New name x', description: 'd', offlineMapsKey: 'k' });
    expect(isErrorResponse(bad) && bad.error).toContain('"origins"');
  });
});

describe('projects service, remaining paths', () => {
  it('wraps a list failure', async () => {
    const { fetchImpl } = scriptedFetch([{ status: 403, body: { code: 'insufficient_scope', message: 'x' } }]);
    const r = await listProjects({ ...testDeps(), fetchImpl });
    expect(isErrorResponse(r) && r.error).toMatch(/^Could not list projects: /);
    expect(isErrorResponse(r) && r.code).toBe('insufficient_scope');
  });
});
