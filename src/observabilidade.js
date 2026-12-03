'use strict';

const client = require('prom-client');

// Registro proprio em vez do global: deixa claro o que esta sendo exportado e
// permite zerar as metricas entre testes.
const registro = new client.Registry();

// Metricas de processo que o Node expoe sozinho: uso de CPU, memoria
// residente, descritores de arquivo e atraso do event loop. Atendem o item
// "consumo de recursos" do painel.
client.collectDefaultMetrics({ register: registro });

const requisicoes = new client.Counter({
  name: 'http_requests_total',
  help: 'Total de requisicoes HTTP recebidas',
  labelNames: ['metodo', 'rota', 'status'],
  registers: [registro],
});

const duracao = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duracao das requisicoes HTTP em segundos',
  labelNames: ['metodo', 'rota', 'status'],
  // Faixas escolhidas para uma API que responde em milissegundos.
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registro],
});

/**
 * Usa o padrao da rota ("/tasks/:id") e nao o caminho real ("/tasks/42").
 * Sem isso, cada id viraria uma serie nova no Prometheus e a memoria dele
 * cresceria sem limite.
 */
function identificarRota(req) {
  if (req.route) {
    return (req.baseUrl || '') + req.route.path;
  }
  return req.path === '/' ? '/' : 'outra';
}

function metricas(req, res, next) {
  const cronometro = duracao.startTimer();

  res.on('finish', () => {
    const etiquetas = {
      metodo: req.method,
      rota: identificarRota(req),
      status: res.statusCode,
    };
    cronometro(etiquetas);
    requisicoes.inc(etiquetas);
  });

  next();
}

/**
 * Log estruturado: uma linha JSON por requisicao. Em contêiner o log vai para
 * a saida padrao, e qualquer coletor consegue ler sem precisar de parser.
 */
function logs(req, res, next) {
  const inicio = Date.now();

  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    console.log(
      JSON.stringify({
        nivel: res.statusCode >= 500 ? 'error' : 'info',
        hora: new Date().toISOString(),
        metodo: req.method,
        caminho: req.originalUrl,
        status: res.statusCode,
        duracao_ms: Date.now() - inicio,
      }),
    );
  });

  next();
}

module.exports = { registro, metricas, logs };
