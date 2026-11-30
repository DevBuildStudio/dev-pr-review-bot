FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY src ./src
# Node can execute TS via type stripping in newer versions; use tsx for reliable production execution.
RUN npm install --no-save tsx
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["./node_modules/.bin/tsx","src/server.ts"]
