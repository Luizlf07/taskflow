'use strict';

const path = require('node:path');
const express = require('express');
const tasks = require('./tasks');
const { pool } = require('./db');
const { registro, metricas, logs } = require('./observabilidade');

const app = express();
app.use(express.json());

// Observabilidade antes das rotas, para que toda requisicao seja medida e
// registrada, inclusive as que terminam em erro.
app.use(logs);
app.use(metricas);

// Interface de interacao: pagina unica servida pela propria aplicacao.
app.use(express.static(path.join(__dirname, '..', 'public')));

// Endpoint lido pelo Prometheus a cada 15 segundos.
app.get('/metrics', async (req, res, next) => {
  try {
    res.set('Content-Type', registro.contentType);
    res.end(await registro.metrics());
  } catch (error) {
    next(error);
  }
});

// Usado pelo healthcheck do contêiner e pelo teste de fumaca do deploy.
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', banco: 'conectado' });
  } catch {
    res.status(503).json({ status: 'degradado', banco: 'indisponivel' });
  }
});

app.get('/tasks', async (req, res, next) => {
  try {
    res.json(await tasks.list(req.query.status));
  } catch (error) {
    next(error);
  }
});

app.get('/tasks/:id', async (req, res, next) => {
  try {
    res.json(await tasks.getById(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/tasks', async (req, res, next) => {
  try {
    res.status(201).json(await tasks.create(req.body));
  } catch (error) {
    next(error);
  }
});

app.patch('/tasks/:id/concluir', async (req, res, next) => {
  try {
    res.json(await tasks.complete(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.delete('/tasks/:id', async (req, res, next) => {
  try {
    await tasks.remove(req.params.id);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// Transforma os erros das regras de negocio na resposta HTTP correspondente.
app.use((error, req, res, next) => {
  res.status(error.statusCode || 500).json({ erro: error.message });
});

module.exports = app;
