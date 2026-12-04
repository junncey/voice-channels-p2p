# Use a lightweight Node.js image https://hub.docker.com/_/node 
FROM node:24-alpine

# Set working directory
WORKDIR /src

# Set environment variables
ENV NODE_ENV="production"

# Copy package*.json and .env dependencies
COPY package*.json ./
COPY .env.template ./.env

# Install necessary system packages
RUN apk add --no-cache bash vim

# Install Node.js dependencies (fail the build immediately if install fails,
# so a broken arm64 image is never published)
RUN npm ci --omit=dev --silent \
    && npm cache clean --force \
    && rm -rf /tmp/* /var/tmp/* /usr/share/doc/*

# Copy the application code, already owned by the runtime user
COPY --chown=node:node app app
COPY --chown=node:node public public

# Rename config.template.js to config.js
COPY --chown=node:node ./app/src/config.template.js ./app/src/config.js

# Run as the non-root "node" user (uid/gid 1000) shipped with the base image
USER node

# Liveness probe (specs/server-ops.md): a process that is alive but no longer
# answering (event loop stuck) is a silent failure that `restart:` policies
# cannot see. The probe resolves the port exactly like the app does (dotenv +
# PORT, default 3000), so a PORT set in the mounted .env is honoured. It sets
# process.exitCode and lets the process end on its own: process.exit() racing
# an in-flight handle trips a libuv assertion on Windows (non-zero exit for a
# healthy instance). A server that accepts but never answers is failed by the
# probe's own 4s timeout.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["node", "-e", "require('dotenv').config({quiet:true});const probe=require('http').get({host:'127.0.0.1',port:process.env.PORT||3000,path:'/healthz',timeout:4000},(res)=>{process.exitCode=res.statusCode===200?0:1;res.resume();});probe.on('timeout',()=>probe.destroy()).on('error',()=>{process.exitCode=1;});"]

# Set default command to start the application
CMD ["npm", "start"]