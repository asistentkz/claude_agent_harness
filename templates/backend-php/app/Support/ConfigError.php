<?php

namespace App\Support;

use RuntimeException;

/** Отказ из-за настроек: консоль выходит с кодом 2, веб отвечает 503. */
final class ConfigError extends RuntimeException {}
