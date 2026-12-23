/// <reference types="jest" />
// nfse-api:AUTH.E2.P1.T1: os ataques ao vivo (`adversarial-f1*.live.test.ts`, que só rodam com NFSE_ADV_LIVE=1) emprestam a sessão de um
// admin real trocando as funções do veredito POR ATRIBUIÇÃO (`attackSession`) e espiando por cima (`spyContractCut`). O `dist/access.js`
// da auth-api reexporta por `__exportStar` (getters sem setter): a atribuição falharia em modo estrito. Os `.live` passam ao harness a
// cópia simples do `jest.mock('auth-api/access', …)` pelo `jest.requireMock`; aqui, sem banco, a MESMA forma prova que o harness troca e
// restaura as quatro funções e espia e restaura as três — a regra segue a REAL.
import { attackSession, spyContractCut } from './live-harness'
import * as real from 'auth-api/access'

jest.mock('auth-api/access', () => ({ __esModule: true, ...jest.requireActual('auth-api/access') }))
const authAccessLive = jest.requireMock('auth-api/access') as any

const FOUR = ['liveIdentity', 'reachableKeys', 'accessVerdict', 'grantedKeys'] as const
const q = { query: jest.fn(async () => [[{ id: 7 }]]) }

describe('AUTH.E2.P1 — o harness dos ataques ao vivo sobre a auth-api/access', () => {
  it('o objeto do módulo real NÃO aceita atribuição (o motivo da cópia simples)', () => {
    const actual = jest.requireActual('auth-api/access') as any
    expect(() => { 'use strict'; actual.liveIdentity = async () => null }).toThrow(TypeError)
  })

  it('a cópia simples começa com as funções REAIS da biblioteca', () => {
    for (const f of FOUR) expect(authAccessLive[f]).toBe((jest.requireActual('auth-api/access') as any)[f])
    expect(real.liveIdentity).toBe(authAccessLive.liveIdentity)      // o `import *` do código vê a MESMA cópia
  })

  it('attackSession troca as quatro funções e o restore devolve as originais', async () => {
    const before = Object.fromEntries(FOUR.map(f => [f, authAccessLive[f]]))
    const attack = await attackSession(authAccessLive, q, 'setes_x', 1)
    expect(attack.liveAdmin).toBe(7)
    for (const f of FOUR) expect(authAccessLive[f]).not.toBe(before[f])
    attack.restore()
    for (const f of FOUR) expect(authAccessLive[f]).toBe(before[f])
  })

  it('spyContractCut espia as três leituras do veredito e o mockRestore devolve as originais', async () => {
    const three = ['reachableKeys', 'grantedKeys', 'accessVerdict'] as const
    const before = Object.fromEntries(three.map(f => [f, authAccessLive[f]]))
    const spy = spyContractCut(authAccessLive)
    expect(await authAccessLive.reachableKeys(q, {}, ['k'])).toEqual([])
    expect(await authAccessLive.grantedKeys(q, {}, ['k'], 'TRANSMITIR')).toEqual([])
    expect(await authAccessLive.accessVerdict(q, {}, ['k'], 'TRANSMITIR')).toBe('not-contracted')
    spy.mockRestore()
    for (const f of three) expect(authAccessLive[f]).toBe(before[f])
  })
})
