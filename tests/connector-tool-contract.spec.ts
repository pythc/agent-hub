import {expect,it} from 'vitest'
import {directConnectionCatalogInput} from '../src/connector-tool-contract.ts'

it('accepts includeSchema with an exact connection and tool selection',()=>{
  expect(directConnectionCatalogInput.safeParse({connection:'app:github',tool:'file_get',includeSchema:true}).success).toBe(true)
  expect(directConnectionCatalogInput.safeParse({connection:'app:github',tool:'file_get'}).success).toBe(true)
})

it('still requires a query (or exact tool) when includeSchema is set',()=>{
  const rejected=directConnectionCatalogInput.safeParse({connection:'app:github',includeSchema:true})
  expect(rejected.success).toBe(false)
  expect(directConnectionCatalogInput.safeParse({query:'github',includeSchema:true}).success).toBe(true)
})

it('rejects mixing an exact tool with a query and explains the exact form',()=>{
  const rejected=directConnectionCatalogInput.safeParse({connection:'app:github',tool:'file_get',query:'file'})
  expect(rejected.success).toBe(false)
  if(!rejected.success)expect(rejected.error.issues[0]?.message).toContain('connection and tool only')
})
