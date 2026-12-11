<?php

namespace App;

final class Greeter
{
    public function greet(string $name): string
    {
        return 'Привет, '.$name.'!';
    }

    public function shout(string $name): string
    {
        return $this->upper($this->greet($name));
    }
}
