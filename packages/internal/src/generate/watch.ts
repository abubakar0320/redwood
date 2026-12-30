#!/usr/bin/env node

import fs from 'fs'
import path from 'path'

import chalk from 'chalk'
import chokidar from 'chokidar'

import { getPaths } from '@redwoodjs/project-config'

import { cliLogger } from '../cliLogger'
import {
  isCellFile,
  isPageFile,
  isDirectoryNamedModuleFile,
  isGraphQLSchemaFile,
} from '../files'
import { warningForDuplicateRoutes } from '../routes'

import { generateClientPreset } from './clientPreset'
import { generate } from './generate'
import {
  generateTypeDefGraphQLApi,
  generateTypeDefGraphQLWeb,
} from './graphqlCodeGen'
import { generateGraphQLSchema } from './graphqlSchema'
import {
  generateMirrorCell,
  generateMirrorDirectoryNamedModule,
  generateTypeDefRouterRoutes,
  generateTypeDefRouterPages,
  mirrorPathForDirectoryNamedModules,
  mirrorPathForCell,
} from './typeDefinitions'

const rwjsPaths = getPaths()

const watcher = chokidar.watch('(web|api)/src/**/*.{ts,js,jsx,tsx}', {
  persistent: true,
  ignored: ['node_modules', '.redwood'],
  ignoreInitial: true,
  cwd: rwjsPaths.base,
  awaitWriteFinish: true,
})

const action = {
  add: 'Created',
  unlink: 'Deleted',
  change: 'Modified',
}

let routesWarningMessage = ''

process.stdin.on('data', async (data) => {
  const str = data.toString().trim().toLowerCase()
  if (str === 'g' || str === 'rs') {
    cliLogger('Re-creating TypeScript definitions and GraphQL schemas')
    await generate()
  }
})

watcher
  .on('ready', async () => {
    const start = Date.now()
    cliLogger('Generating full TypeScript definitions and GraphQL schemas')
    const { files, errors } = await generate()
    cliLogger(`Done.`)
    cliLogger.debug(`\nCreated ${files.length} in ${Date.now() - start} ms`)

    if (errors.length > 0) {
      for (const { message, error } of errors) {
        console.error(message)
        console.error(error)
        console.log()
      }
    }

    routesWarningMessage = warningForDuplicateRoutes()

    if (routesWarningMessage) {
      console.warn(routesWarningMessage)
    }
  })
  .on('all', async (eventName, p) => {
    cliLogger.trace(
      `File system change: ${chalk.magenta(eventName)} ${chalk.dim(p)}`,
    )
    if (!['add', 'change', 'unlink'].includes(eventName)) {
      return
    }
    const eventTigger = eventName as 'add' | 'change' | 'unlink'
    const absPath = path.join(rwjsPaths.base, p)

    // Track the time in debug
    const start = Date.now()
    const finished = (type: string) =>
      cliLogger.debug(
        action[eventTigger],
        type + ':',
        chalk.dim(p),
        chalk.dim.italic(Date.now() - start + ' ms'),
      )

    // On unlink the file is already gone, so the AST based checks in
    // isCellFile/isPageFile/isGraphQLSchemaFile cannot run. Fall back to
    // checking the path shape so deletions still regenerate the type
    // definitions instead of crashing with ENOENT.
    const isDeleted = eventName === 'unlink'
    const fileName = path.parse(absPath).name

    if (
      absPath.includes('Cell') &&
      (isDeleted
        ? isDirectoryNamedModuleFile(absPath) &&
          absPath.startsWith(rwjsPaths.web.src)
        : isCellFile(absPath))
    ) {
      await generateTypeDefGraphQLWeb()
      await generateClientPreset()
      if (isDeleted) {
        const mirrorPath = mirrorPathForCell(absPath, rwjsPaths)[0]
        if (fs.existsSync(mirrorPath)) {
          fs.unlinkSync(mirrorPath)
        }
      } else {
        generateMirrorCell(absPath, rwjsPaths)
      }
      finished('Cell')
    } else if (absPath === rwjsPaths.web.routes) {
      generateTypeDefRouterRoutes()
      routesWarningMessage = warningForDuplicateRoutes()
      finished('Routes')
    } else if (
      absPath.includes('Page') &&
      (isDeleted
        ? fileName.endsWith('Page') &&
          absPath.startsWith(rwjsPaths.web.pages)
        : isPageFile(absPath))
    ) {
      generateTypeDefRouterPages()
      finished('Page')
    } else if (isDirectoryNamedModuleFile(absPath)) {
      if (isDeleted) {
        const mirrorPath = mirrorPathForDirectoryNamedModules(
          absPath,
          rwjsPaths,
        )[0]
        if (fs.existsSync(mirrorPath)) {
          fs.unlinkSync(mirrorPath)
        }
      } else {
        generateMirrorDirectoryNamedModule(absPath, rwjsPaths)
      }
      finished('Directory named module')
    } else if (
      isDeleted ? /\.sdl\.(ts|js)$/.test(absPath) : isGraphQLSchemaFile(absPath)
    ) {
      await generateGraphQLSchema()
      await generateTypeDefGraphQLApi()
      finished('GraphQL Schema')
    }

    if (routesWarningMessage) {
      console.warn(routesWarningMessage)
    }
  })
