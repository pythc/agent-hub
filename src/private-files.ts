import {realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {terminalCredentialFiles} from './terminal/profile.ts'

/** Host credential paths only; never copy their contents into task metadata. */
export function hostPrivateFiles():string[]{
 const files=terminalCredentialFiles()
 for(const envFile of [process.env.ROPPO_ENV_FILE,process.env.AGENTHUB_ENV_FILE])if(envFile)files.push(resolve(envFile))
 const paths=new Set(files)
 for(const path of files)try{paths.add(realpathSync(path))}catch{}
 return [...paths]
}

export function isHostPrivateFile(path:string){return hostPrivateFiles().includes(path)}
