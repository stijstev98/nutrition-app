FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3080 DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir /data && chown node:node /data
COPY server server
COPY public public
USER node
VOLUME /data
EXPOSE 3080
CMD ["node", "server/index.js"]
